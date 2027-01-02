// Verxl Code: pi (the coding agent) driven from the Verxl page. Pi runs only on the person's own computer, inside the
// Verxl desktop app, in a folder they pick. Nothing runs code on Verxl's servers; in a browser or on a phone, Chat works
// and Code points to the desktop app.
import React, { useEffect, useMemo, useRef, useState, lazy, Suspense } from "react";
import { Lock, Settings, Shuffle, Copy, Check } from "lucide-react";
import SideList, { type SideAction } from "./SideList";
import { Marked } from "marked";
import { ago, machineTint } from "../lib/machines";
import type { CatalogModel } from "./ModelBrowser";
const ModelBrowser = lazy(() => import("./ModelBrowser").then((m) => ({ default: m.ModelBrowser })));
import { DEFAULT_FLUID, pickFluidFallback, type FluidConfig, type FluidDeviceInfo } from "./FluidContinuePanel";
import { decryptChatPayload, encryptChatPayload } from "../lib/chatCrypto";
import { ContextIndicator } from "./ContextIndicator";
import type { MemorySettingsState } from "./MemorySettingsPanel";
import {
  buildCodeContextSnapshot,
  extractUsageTokens,
  resolveModelContextWindow,
  type UsageTokens,
} from "../lib/contextUsage";

// same look as Chat (markdown, chat-prose), but raw HTML in model output is shown as text, never rendered
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const md = new Marked({ renderer: { html: (t: any) => esc(String(t?.text ?? t ?? "")) } } as any);
const toHtml = (t: string) => { try { return md.parse(t) as string; } catch { return esc(t); } };

type Block = { kind: "text" | "thinking" | "tool"; text: string; id?: string; name?: string; args?: any; out?: string; status?: "run" | "ok" | "err" };
type Item = { role: "user" | "assistant" | "note"; blocks: Block[]; error?: string };
type Link = { send: (o: any) => void; close: () => void };

type Cloud = { id: string; device_id: string; device_name: string; title: string; folder: string; session_path: string; updated_at: string; size?: number; pinned?: boolean; group?: string };
type Viewing = { chat: Cloud & { items: Item[] }; ask: Item[] };

// a chat's id: the machine plus pi's session file, so the same session updates one record
function chatId(device: string, sessionPath: string) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  const s = `${device}|${sessionPath}`;
  for (let i = 0; i < s.length; i++) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619) >>> 0; h2 = Math.imul(h2 ^ s.charCodeAt(i), 2246822519) >>> 0; }
  return `cc_${device.slice(0, 12)}_${h1.toString(36)}${h2.toString(36)}`;
}
// what is kept online: text, reasoning and tool calls, with long outputs shortened
const forCloud = (items: Item[]): Item[] => items.map((it) => ({
  role: it.role, error: it.error,
  blocks: it.blocks.map((b) => ({ kind: b.kind, text: (b.text || "").slice(0, 20000), id: b.id, name: b.name, args: b.args, status: b.status, out: b.out ? b.out.slice(-4000) : undefined })),
}));
// a plain-text version of a chat, for asking about it or carrying it to another machine
function transcript(items: Item[], max = 24000): string {
  const out: string[] = [];
  for (const it of items) {
    if (it.role === "note") continue;
    const parts = it.blocks.map((b) => b.kind === "text" ? b.text : b.kind === "tool" ? `[tool ${b.name}: ${brief(b.args)}${b.status === "err" ? " (failed)" : ""}]${b.out ? `\n${b.out.slice(-600)}` : ""}` : "").filter(Boolean);
    if (parts.length) out.push(`${it.role === "user" ? "User" : "Agent"}: ${parts.join("\n")}`);
  }
  const all = out.join("\n\n");
  return all.length > max ? "…" + all.slice(-max) : all;
}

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

export const CodeAgent: React.FC<{
  token: string | null;
  chatKey?: CryptoKey | null;
  models: { id: string; name: string }[];
  modelContextMap?: Record<string, number>;
  memorySettings?: MemorySettingsState;
  onRememberModel?: (m: CatalogModel) => void;
  onChat: () => void;
  onSignIn: () => void;
  onSettings?: () => void;
  fluid?: FluidConfig;
  onFluid?: (f: FluidConfig) => void;
  onDevicesChange?: (devs: FluidDeviceInfo[]) => void;
}> = ({ token, chatKey = null, models, modelContextMap, memorySettings, onRememberModel, onChat, onSignIn, onSettings, fluid = DEFAULT_FLUID, onFluid, onDevicesChange }) => {
  const [folder, setFolder] = useState<string>(() => { try { return localStorage.getItem("vrxl_code_folder") || ""; } catch { return ""; } });
  const [remoteFolder, setRemoteFolder] = useState<string>("");
  const [status, setStatus] = useState<"idle" | "connecting" | "ready" | "error">("idle");
  const [err, setErr] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [picking, setPicking] = useState(false);
  const [model, setModel] = useState<string>(() => { try { return localStorage.getItem("vrxl_code_model") || ""; } catch { return ""; } });
  const [think, setThink] = useState<string>("medium");
  const [piContextWindow, setPiContextWindow] = useState<number | null>(null);
  const [piUsage, setPiUsage] = useState<(UsageTokens & { itemCount?: number }) | null>(null);
  const [viewingUsage, setViewingUsage] = useState<(UsageTokens & { itemCount?: number }) | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const link = useRef<Link | null>(null);
  const pending = useRef<Map<string, (r: any) => void>>(new Map());
  const endRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [items]);
  useEffect(() => () => link.current?.close(), []);
  // phone / browser: drive Code on one of your own computers through the relay (code runs there, never on a server)
  const [devices, setDevices] = useState<{ id: string; name: string }[] | null>(null);
  const [hwStats, setHwStats] = useState<Record<string, { ram_total_mb?: number; ram_free_mb?: number; disk_free_gb?: number; cpus?: number; busy?: boolean }>>({});
  const hwStatsRef = useRef(hwStats);
  hwStatsRef.current = hwStats;
  const fluidRef = useRef(fluid);
  fluidRef.current = fluid;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const autoContinueAfterConnect = useRef(false);
  const chosen = useRef<string>("");
  const activeFolder = chosen.current ? (remoteFolder || folder) : folder;
  const relayWs = useRef<WebSocket | null>(null);
  const ownId = useRef<string>("");
  const [target, setTarget] = useState<string>(() => { try { return localStorage.getItem("vrxl_code_device") || (native() ? "local" : ""); } catch { return native() ? "local" : ""; } });
  const [opts, setOpts] = useState<{ autostart: boolean; background: boolean; node?: boolean; localModels?: boolean } | null>(null);
  const [ownName, setOwnName] = useState("This computer");
  // every machine's chats, cached so the list shows at once and never empties while switching machines
  const [cloud, setCloudRaw] = useState<Cloud[]>(() => { try { return JSON.parse(localStorage.getItem("vrxl_code_cloud") || "[]"); } catch { return []; } });
  const setCloud = (u: Cloud[] | ((p: Cloud[]) => Cloud[])) => setCloudRaw((prev) => { const next = typeof u === "function" ? (u as any)(prev) : u; try { localStorage.setItem("vrxl_code_cloud", JSON.stringify(next.slice(0, 400))); } catch {} return next; });
  const [menuOpen, setMenuOpen] = useState(false);
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [asking, setAsking] = useState(false);
  const pendingOpen = useRef<string>("");
  const carry = useRef<Cloud | null>(null);   // a chat from an offline machine, continued here
  const carryItems = useRef<Item[]>([]);
  const itemsRef = useRef<Item[]>([]);
  useEffect(() => { itemsRef.current = items; }, [items]);
  const authed = (init?: RequestInit) => ({ ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } });
  const decodeCloudMeta = async (raw: any): Promise<Cloud> => {
    if (raw?.e2ee && raw.meta_ciphertext) {
      if (chatKey) {
        try {
          const dec = await decryptChatPayload<{ title?: string; folder?: string; session_path?: string }>(raw.meta_ciphertext, chatKey);
          return { ...raw, title: dec.title || "Encrypted chat", folder: dec.folder || "", session_path: dec.session_path || "" };
        } catch {}
      }
      return { ...raw, title: "Encrypted chat (unlock wallet)", folder: "", session_path: "" };
    }
    return raw;
  };
  const decodeCloudItems = async (raw: any): Promise<Item[]> => {
    if (raw?.e2ee && raw.content_ciphertext) {
      if (chatKey) {
        try {
          const dec = await decryptChatPayload<{ items?: Item[] }>(raw.content_ciphertext, chatKey);
          return Array.isArray(dec?.items) ? dec.items : [];
        } catch {}
      }
      return [];
    }
    return Array.isArray(raw?.items) ? raw.items : [];
  };
  const buildCloudPutBody = async (p: { id: string; device_id: string; device_name: string; title: string; folder: string; session_path: string; items: Item[]; stub?: boolean; updated_at?: string }) => {
    if (chatKey) {
      const meta_ciphertext = await encryptChatPayload({ title: p.title, folder: p.folder, session_path: p.session_path } as any, chatKey);
      const content_ciphertext = p.stub ? "" : await encryptChatPayload({ items: p.items } as any, chatKey);
      return JSON.stringify({ id: p.id, device_id: p.device_id, device_name: p.device_name, e2ee: true, meta_ciphertext, content_ciphertext, stub: p.stub, updated_at: p.updated_at });
    }
    return JSON.stringify(p);
  };
  const loadCloud = async () => {
    if (!token) return;
    try {
      const r = await fetch("/api/code/chats", authed());
      const j: any = await r.json();
      if (r.ok) {
        const list = await Promise.all((j.chats || []).map(decodeCloudMeta));
        setCloud(list);
      }
    } catch {}
  };
  useEffect(() => { void loadCloud(); }, [token, chatKey]); // eslint-disable-line react-hooks/exhaustive-deps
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
        if (m.type === "relay_devices") {
          const list = (m.devices || []).filter((d: any) => d.id !== ownId.current && (d.code === true || !String(d.platform || "").endsWith("-node")));
          setDevices(list);
          // Request fresh hardware headroom (free RAM / disk) from each online remote machine
          for (const d of list) {
            if (sock.readyState === 1) sock.send(JSON.stringify({ to: d.id, msg: { type: "remote_stats" } }));
          }
          // Fluid continue: if the active remote machine just dropped offline mid-conversation, carry over automatically
          if (chosen.current && !list.some((d: any) => d.id === chosen.current) && fluidRef.current.on) {
            void triggerFluidFailover(chosen.current, list, "went offline");
          }
          return;
        }
        if (m.type === "relay_error") { setErr(m.error); return; }
        if (m.msg?.type === "host_stats" && m.device) {
          setHwStats((prev) => ({
            ...prev,
            [m.device]: {
              ram_total_mb: m.msg.ram_total_mb,
              ram_free_mb: m.msg.ram_free_mb,
              disk_free_gb: m.msg.disk_free_gb,
              cpus: m.msg.cpus,
              busy: Boolean(m.msg.busy),
            },
          }));
          return;
        }
        if (!m.msg || m.device !== chosen.current) return;
        if (m.msg.type === "host_ready") { setRemoteFolder(m.msg.cwd || ""); void afterConnect(); return; }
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
    setTarget(id); setItems([]); setErr(null); setViewing(null);
    setPiUsage(null); setPiContextWindow(null); setViewingUsage(null); setCompactError(null);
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
  const stubbed = useRef<Set<string>>(new Set());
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
      (window as any).verxlNative?.node?.info?.().then((n: any) => n?.name && setOwnName(n.name)).catch(() => {});
      if (!folder) setFolder(i.cwd);
      if (target === "local" || !target) void connect(false, folder || i.cwd);
    }).catch(() => { if (folder) void connect(); });
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  const setOpt = async (k: "autostart" | "background" | "node" | "localModels", v: boolean) => { const r = await native()?.settings?.({ [k]: v }); if (r) setOpts(r); };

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

  const lastUsageFromMessages = (msgs: any[]): UsageTokens | null => {
    if (!Array.isArray(msgs)) return null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m?.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted") {
        const u = extractUsageTokens(m.usage);
        if (u) return u;
      }
    }
    return null;
  };

  const applyLoadedMessages = (msgs: any[]) => {
    const built = fromMessages(msgs || []);
    setItems(built);
    const u = lastUsageFromMessages(msgs || []);
    setPiUsage(u ? { ...u, itemCount: built.filter((it) => it.role !== "note").length } : null);
  };

  const onRecord = (line: string) => {
    let r: any; try { r = JSON.parse(line); } catch { return; }
    if (r.type === "response" && r.id && pending.current.has(r.id)) { pending.current.get(r.id)!(r); pending.current.delete(r.id); return; }
    if (r.type === "host_sessions") { setPast(r.sessions || []); return; }
    if (r.type === "host_exit" || r.type === "host_error") {
      setBusy(false);
      setCompacting(false);
      if (chosen.current && fluidRef.current.on && itemsRef.current.some((it) => it.role === "user")) {
        void triggerFluidFailover(chosen.current, devices || [], r.error || "disconnected");
        return;
      }
      setStatus("error");
      setErr(r.error || "The agent stopped.");
      return;
    }
    if (r.type === "agent_start") setBusy(true);
    if (r.type === "agent_settled") {
      setBusy(false);
      setPiUsage((prev) => (prev ? { ...prev, itemCount: itemsRef.current.filter((it) => it.role !== "note").length } : prev));
      void loadPast();
      setTimeout(() => void sync(), 300);
    }
    if ((r.type === "message_end" || r.type === "turn_end") && r.message?.role === "assistant" && r.message?.stopReason !== "error" && r.message?.stopReason !== "aborted") {
      const u = extractUsageTokens(r.message.usage);
      if (u) setPiUsage(u);
    }
    if (r.type === "compaction_start") {
      setCompacting(true);
      setCompactError(null);
    }
    if (r.type === "compaction_end") {
      setCompacting(false);
      if (r.result) {
        const after = Number(r.result.estimatedTokensAfter || 0);
        setPiUsage(after > 0 ? { total: after, input: after, output: 0, cacheRead: 0, cacheWrite: 0 } : null);
        void call({ type: "get_messages" }).then((ms) => {
          if (Array.isArray(ms?.data?.messages)) {
            const built = fromMessages(ms.data.messages);
            setItems(built);
            const u = lastUsageFromMessages(ms.data.messages);
            if (u) setPiUsage({ ...u, itemCount: built.filter((it) => it.role !== "note").length });
            else if (after > 0) setPiUsage({ total: after, input: after, output: 0, cacheRead: 0, cacheWrite: 0, itemCount: built.filter((it) => it.role !== "note").length });
          }
        });
      } else if (!r.aborted && r.errorMessage) {
        setCompactError(String(r.errorMessage).slice(0, 140));
      }
    }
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
    const ctxWin = Number(st?.data?.model?.contextWindow ?? st?.data?.model?.context_window ?? 0);
    setPiContextWindow(ctxWin > 0 ? Math.floor(ctxWin) : null);
    if (st?.data?.thinkingLevel) setThink(st.data.thinkingLevel);
    if (st?.data?.isStreaming) setBusy(true);
    setCurrent(st?.data?.sessionFile || "");
    const ms = await call({ type: "get_messages" });
    applyLoadedMessages(ms?.data?.messages || []);
    if (pendingOpen.current) { const p = pendingOpen.current; pendingOpen.current = ""; await openPast(p); }
    else if (carry.current) {
      await call({ type: "new_session" });
      setPiUsage(null);
      const c = carry.current;
      const autoResume = autoContinueAfterConnect.current;
      autoContinueAfterConnect.current = false;
      setItems([{ role: "note", blocks: [{ kind: "text", text: `Continuing “${c.title || "a chat"}” from ${c.device_name || "another machine"}. pi starts fresh here; ${autoResume ? "resuming automatically." : "your first message carries the earlier conversation along."}` }] }]);
      if (autoResume) {
        carry.current = null;
        const msg = `This continues a coding session from "${c.device_name}" (${c.folder || "unknown"}) because that machine went offline. Files from that machine may not be here. Earlier conversation:\n\n${transcript(carryItems.current, 20000)}\n\n---\n\nContinue where the previous machine left off, or summarize what was done and what you need next.`;
        await call({ type: "prompt", message: msg });
      }
    }
  };

  // keep this session online (encrypted), tagged with the machine it runs on
  const runningId = () => (chosen.current || ownId.current || "");
  const runningName = () => (chosen.current ? (devices || []).find((d) => d.id === chosen.current)?.name || "Remote" : ownName);
  const sync = async () => {
    if (!token || !link.current) return;
    const list = itemsRef.current.filter((it) => it.role !== "note");
    if (!list.some((it) => it.role === "user")) return;
    const st = await call({ type: "get_state" });
    const sf = st?.data?.sessionFile;
    const dev = runningId();
    if (!sf || !dev) return;
    setCurrent(sf);
    const first = list.find((it) => it.role === "user");
    const title = (first?.blocks.map((b) => b.text).join(" ") || "").replace(/\s+/g, " ").slice(0, 80);
    try {
      const body = await buildCloudPutBody({ id: chatId(dev, sf), device_id: dev, device_name: runningName(), title, folder: activeFolder, session_path: sf, items: forCloud(list) });
      await fetch("/api/code/chats", authed({ method: "PUT", body }));
      void loadCloud();
    } catch {}
  };

  const connect = async (restart = false, dir = folder, modelOverride?: string) => {
    if (!token) return;
    link.current?.close(); link.current = null;
    setErr(null); setStatus("connecting");
    try {
      const n = native();
      if (!n) { setStatus("idle"); return; }
      const off = n.onRecord(onRecord);
      link.current = { send: (o: any) => n.send(JSON.stringify(o)), close: () => off() };
      await n.start({ cwd: dir, token, model: modelOverride ?? model, restart });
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
    if (!text) return;
    if (viewing) { setInput(""); await ask(text); return; }
    if (status !== "ready") return;
    setInput("");
    setItems((p) => [...p, { role: "user", blocks: [{ kind: "text", text }] }]);
    let message = text;
    if (carry.current) {
      const c = carry.current; carry.current = null;
      message = `This continues a coding session that ran on another machine ("${c.device_name}", folder ${c.folder || "unknown"}). Files from that machine may not be here. Earlier conversation:\n\n${transcript(carryItems.current, 20000)}\n\n---\n\n${text}`;
    }
    const r = await call({ type: "prompt", message, ...(busy ? { streamingBehavior: "steer" } : {}) });
    if (r && r.success === false) setItems((p) => [...p, { role: "note", blocks: [{ kind: "text", text: r.error || "Not sent." }] }]);
  };

  // Ask about a chat whose machine is offline: a plain chat with the conversation as context, no tools, nothing runs.
  const ask = async (q: string) => {
    if (!viewing || !token) return;
    const v = viewing;
    const history = [...v.ask, { role: "user" as const, blocks: [{ kind: "text" as const, text: q }] }];
    setViewing({ ...v, ask: history }); setAsking(true);
    try {
      const msgs = [
        { role: "system", content: `You help the user with a coding session that ran on their machine "${v.chat.device_name}" in ${v.chat.folder || "a folder"}. That machine is offline, so you can't run anything or see files; answer from the conversation below and say when you'd need to look at the code.\n\nThe session:\n${transcript(v.chat.items)}` },
        ...history.map((it) => ({ role: it.role === "user" ? "user" : "assistant", content: it.blocks.map((b) => b.text).join("\n") })),
      ];
      const r = await fetch("/v1/chat/completions", authed({ method: "POST", body: JSON.stringify({ model: model || models[0]?.id, messages: msgs, stream: false }) }));
      const j: any = await r.json().catch(() => ({}));
      const u = extractUsageTokens(j?.usage);
      const text = j?.choices?.[0]?.message?.content || j?.error?.message || `No answer (HTTP ${r.status}).`;
      const nextAsk = [...history, { role: "assistant" as const, blocks: [{ kind: "text" as const, text }], error: r.ok ? undefined : "" }];
      setViewing((cur) => cur && cur.chat.id === v.chat.id ? { ...cur, ask: nextAsk } : cur);
      if (u && r.ok) {
        const totalItems = [...v.chat.items, ...nextAsk].filter((it) => it.role !== "note").length;
        setViewingUsage({ ...u, itemCount: totalItems });
      }
    } finally { setAsking(false); }
  };
  // open a chat from the list: on its machine when that is online, else read it and choose what to do
  // sessions this machine has but never sent: list them online (title only) so other devices see them too
  useEffect(() => {
    if (status !== "ready" || !token || !past.length) return;
    const dev = runningId(); if (!dev) return;
    const have = new Set(cloud.map((c) => c.id));
    const todo = past.slice(0, 60).map((p) => ({ p, id: chatId(dev, p.path) })).filter((x) => !have.has(x.id) && !stubbed.current.has(x.id));
    if (!todo.length) return;
    todo.forEach((x) => stubbed.current.add(x.id));
    void Promise.all(todo.map(async ({ p, id }) => {
      const body = await buildCloudPutBody({ id, device_id: dev, device_name: runningName(), title: p.title, folder: activeFolder, session_path: p.path, items: [], stub: true, updated_at: new Date(p.mtime).toISOString() });
      return fetch("/api/code/chats", authed({ method: "PUT", body })).catch(() => {});
    })).then(() => loadCloud());
  }, [past, status]); // eslint-disable-line react-hooks/exhaustive-deps
  const deviceOnline = (id: string) => (native() && id === ownId.current) || (devices || []).some((d) => d.id === id);
  const openChat = async (c: Cloud) => {
    setShowList(false);
    const here = runningId();
    if (status === "ready" && c.device_id === here) { setViewing(null); await openPast(c.session_path); return; }
    if (deviceOnline(c.device_id)) { pendingOpen.current = c.session_path; pickDevice(c.device_id === ownId.current && native() ? "local" : c.device_id); return; }
    try {
      const r = await fetch(`/api/code/chats?id=${encodeURIComponent(c.id)}`, authed());
      const j: any = await r.json();
      if (r.ok) {
        const decMeta = await decodeCloudMeta(j.chat);
        const decItems = await decodeCloudItems(j.chat);
        setViewingUsage(null);
        setViewing({ chat: { ...c, ...decMeta, items: decItems }, ask: [] });
      }
    } catch (e: any) { setErr(String(e?.message || e)); }
  };
  // fork: a new session on any machine that starts from this chat's conversation; the original stays as it was
  const forkTo = async (c: Cloud, deviceId: string) => {
    setErr(null); setShowList(false);
    let list: Item[] = [];
    const isCurrent = status === "ready" && c.device_id === runningId() && c.session_path === current;
    if (isCurrent) list = itemsRef.current.filter((it) => it.role !== "note");
    else if (viewing && viewing.chat.id === c.id) list = viewing.chat.items;
    else if (!c.id.startsWith("local:")) {
      try { const r = await fetch(`/api/code/chats?id=${encodeURIComponent(c.id)}`, authed()); const j: any = await r.json(); if (r.ok) list = await decodeCloudItems(j.chat); } catch {}
    }
    if (!list.length) { setErr(`“${c.title || "This chat"}” hasn't been opened since it was saved, so there's nothing to copy yet. Open it once on ${c.device_name || "its machine"}, then fork.`); return; }
    carry.current = c; carryItems.current = list;
    setViewing(null);
    if (deviceId === target && status === "ready") { void afterConnect(); return; }
    pickDevice(deviceId);
  };
  const continueOn = (deviceId: string) => { if (viewing) void forkTo(viewing.chat, deviceId); };
  const triggerFluidFailover = async (failedId: string, onlineRemote: { id: string; name: string }[], reason: string) => {
    const list = itemsRef.current.filter((it) => it.role !== "note");
    if (!list.length) return;
    const cands: FluidDeviceInfo[] = [
      ...(native() ? [{ id: "local", name: `${ownName} (this computer)`, online: true, ram_free_mb: 4096, disk_free_gb: 20 }] : []),
      ...onlineRemote.map((d) => ({ id: d.id, name: d.name, online: true, ...(hwStatsRef.current[d.id] || {}) })),
    ];
    const next = pickFluidFallback(fluidRef.current, cands, failedId);
    if (!next) {
      setStatus("error");
      setErr(`Machine ${reason} and no other online machine is available for Fluid continue.`);
      return;
    }
    const oldName = (devices || []).find((d) => d.id === failedId)?.name || failedId;
    carry.current = {
      id: `fluid:${Date.now()}`,
      device_id: failedId,
      device_name: oldName,
      title: "Active session",
      folder,
      session_path: current,
      updated_at: new Date().toISOString(),
    };
    carryItems.current = list;
    autoContinueAfterConnect.current = busyRef.current;
    setViewing(null);
    pickDevice(next.id);
  };
  const realId = (c: Cloud) => (c.id.startsWith("local:") ? chatId(c.device_id, c.session_path) : c.id);
  const ensureSaved = async (c: Cloud) => {
    if (!c.id.startsWith("local:")) return c.id;
    const id = realId(c);
    const body = await buildCloudPutBody({ id, device_id: c.device_id, device_name: c.device_name, title: c.title, folder: c.folder, session_path: c.session_path, items: [], stub: true, updated_at: c.updated_at });
    await fetch("/api/code/chats", authed({ method: "PUT", body })).catch(() => {});
    return id;
  };
  const setMeta = async (c: Cloud, patch: { pinned?: boolean; group?: string }) => {
    const id = realId(c);
    setCloud((prev) => prev.some((x) => x.id === id) ? prev.map((x) => (x.id === id ? { ...x, ...patch } : x)) : [{ ...c, id, ...patch }, ...prev]);
    await ensureSaved(c);
    await fetch("/api/code/chats", authed({ method: "PATCH", body: JSON.stringify({ id, ...patch }) })).catch(() => {});
    void loadCloud();
  };
  const forgetChat = async (c: Cloud) => {
    await fetch(`/api/code/chats?id=${encodeURIComponent(c.id)}`, authed({ method: "DELETE" })).catch(() => {});
    if (viewing?.chat.id === c.id) setViewing(null);
    void loadCloud();
  };

  const pickModel = async (id: string) => {
    setErr(null);
    setModel(id);
    setPiContextWindow(null);
    try { localStorage.setItem("vrxl_code_model", id); } catch {}
    if (status === "ready") {
      const res = await call({ type: "set_model", provider: "verxl", modelId: id });
      if (res && res.success === false) {
        // pi's models.json is fetched at startup; if this model (e.g. newly added route or personal provider)
        // wasn't in the initial snapshot, reload pi seamlessly in --continue mode to pick it up.
        if (!chosen.current && native()) {
          await connect(true, folder, id);
          return;
        }
        setErr(res.error || `${id} isn't loaded on the remote machine yet. Restart the remote agent to pick it up.`);
        return;
      }
      const st = await call({ type: "get_state" });
      const ctxWin = Number(st?.data?.model?.contextWindow ?? st?.data?.model?.context_window ?? 0);
      if (ctxWin > 0) setPiContextWindow(Math.floor(ctxWin));
    }
  };
  const pickThink = async (l: string) => { setThink(l); if (status === "ready") await call({ type: "set_thinking_level", level: l }); };
  const newSession = async () => {
    if (status !== "ready") return;
    await call({ type: "new_session" });
    setItems([]);
    setPiUsage(null);
    setCompactError(null);
    void loadPast();
  };
  const openPast = async (p: string) => {
    if (!p || status !== "ready") return;
    await call({ type: "switch_session", sessionPath: p });
    setCurrent(p); setShowList(false); setCompactError(null);
    const ms = await call({ type: "get_messages" });
    applyLoadedMessages(ms?.data?.messages || []);
    setTimeout(() => void sync(), 300);
  };
  const compactNow = async () => {
    if (status !== "ready" || viewing || busy || compacting) return;
    setCompacting(true);
    setCompactError(null);
    try {
      const r = await call({ type: "compact" });
      if (r && r.success === false) {
        setCompacting(false);
        setCompactError(String(r.error || "Compaction unavailable on this pi version.").slice(0, 140));
      } else {
        // Some pi builds resolve compact synchronously via response without emitting compaction_end.
        const after = Number(r?.data?.estimatedTokensAfter ?? r?.result?.estimatedTokensAfter ?? 0);
        const ms = await call({ type: "get_messages" });
        if (Array.isArray(ms?.data?.messages)) {
          const built = fromMessages(ms.data.messages);
          setItems(built);
          const u = lastUsageFromMessages(ms.data.messages);
          const count = built.filter((it) => it.role !== "note").length;
          if (u) setPiUsage({ ...u, itemCount: count });
          else if (after > 0) setPiUsage({ total: after, input: after, output: 0, cacheRead: 0, cacheWrite: 0, itemCount: count });
        }
        setCompacting(false);
      }
    } catch (e: any) {
      setCompacting(false);
      setCompactError(String(e?.message || e).slice(0, 140));
    }
  };

  const [copiedToolKey, setCopiedToolKey] = useState<string | null>(null);
  const copyToolOut = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedToolKey(key);
    setTimeout(() => setCopiedToolKey((cur) => (cur === key ? null : cur)), 1400);
  };

  const toolTagStyle = (name?: string) => {
    const n = String(name || "").toLowerCase();
    if (n === "bash" || n === "shell" || n === "exec") return "text-[#e8d38a] bg-[#e8d38a]/10 border-[#e8d38a]/25";
    if (n === "edit" || n === "write" || n === "patch") return "text-[#b8f6dd] bg-[#b8f6dd]/10 border-[#b8f6dd]/25";
    if (n === "read" || n === "grep" || n === "find" || n === "ls") return "text-[#9ab8d9] bg-[#9ab8d9]/10 border-[#9ab8d9]/25";
    if (n.includes("mcp")) return "text-[#d5b8f6] bg-[#d5b8f6]/10 border-[#d5b8f6]/25";
    return "text-[#c9d4d1] bg-white/[0.05] border-white/10";
  };

  const renderToolOutput = (name: string | undefined, out: string) => {
    const trimmed = out.slice(-20000);
    const isDiff = /^(edit|write|patch)$/i.test(String(name || "")) || (/^(\+\+\+|---|@@ )/m.test(trimmed) && /^[+-][^+-]/m.test(trimmed));
    if (!isDiff) {
      return <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-white/[0.07] px-3 py-2 font-mono text-[11px] leading-relaxed text-[#c9d3d1]">{trimmed}</pre>;
    }
    return (
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-white/[0.07] px-3 py-2 font-mono text-[11px] leading-relaxed">
        {trimmed.split("\n").map((line, idx) => {
          const cls = line.startsWith("+") && !line.startsWith("+++")
            ? "bg-[#b8f6dd]/10 text-[#b8f6dd]"
            : line.startsWith("-") && !line.startsWith("---")
            ? "bg-[#d99a9a]/10 text-[#d99a9a]"
            : line.startsWith("@@")
            ? "text-[#9ab8d9]"
            : "text-[#c9d3d1]";
          return <div key={idx} className={cls}>{line || " "}</div>;
        })}
      </pre>
    );
  };

  const renderItems = (list: Item[], tintLine?: string) => (<>
    {list.map((it, i) => it.role === "note" ? (
          <div key={i} className="text-[12px] text-[#65737b]">{it.blocks.map((b) => b.text).join(" ")}</div>
        ) : (
          <div key={i} className={`flex flex-col ${it.role === "user" ? "items-end" : "items-start"} space-y-1`}>
            <div style={it.role === "user" ? { borderColor: tintLine || "rgba(255,255,255,0.07)" } : undefined} className={`select-text text-[13.5px] leading-7 ${it.role === "user" ? "max-w-[85%] whitespace-pre-wrap rounded-[6px] border bg-[#111a17] px-4 py-3 text-[#e8f0ec]" : "w-full min-w-0 space-y-2 text-[#dfe9e4]"}`}>
              {it.blocks.map((b, j) => b.kind === "text" ? (
                it.role === "assistant"
                  ? <div key={j} className="chat-prose select-text" dangerouslySetInnerHTML={{ __html: toHtml(b.text) }} />
                  : <div key={j}>{b.text}</div>
              ) : b.kind === "thinking" ? (
                <details key={j} className="overflow-hidden rounded-[3px] border border-slate-800/80 bg-[#060a0e]">
                  <summary className="cursor-pointer px-3 py-2 text-[11.5px] text-slate-400 hover:text-slate-200">Reasoning</summary>
                  <div className="whitespace-pre-wrap border-t border-slate-800/40 p-3 text-[11px] italic leading-relaxed text-slate-400">{b.text}</div>
                </details>
              ) : (
                <details key={j} className="overflow-hidden rounded-[3px] border border-white/[0.08] bg-[#060a0e] text-[11.5px]">
                  <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 hover:bg-white/[0.02]">
                    {b.status === "run" ? (
                      <span className="h-2.5 w-2.5 shrink-0 animate-spin rounded-full border-[1.5px] border-[#b8f6dd] border-t-transparent" />
                    ) : (
                      <span className={`shrink-0 font-mono ${b.status === "err" ? "text-[#d99a9a]" : "text-[#b8f6dd]"}`}>{b.status === "err" ? "✕" : "✓"}</span>
                    )}
                    <span className={`shrink-0 border px-1.5 py-0.5 font-mono text-[10px] leading-none ${toolTagStyle(b.name)}`}>{b.name || "tool"}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#8b989e]">{brief(b.args)}</span>
                    {b.out && (
                      <button
                        type="button"
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); copyToolOut(`${i}-${j}`, b.out || ""); }}
                        className="shrink-0 p-1 text-[#65737b] hover:text-white"
                        title="Copy tool output"
                        aria-label="Copy tool output"
                      >
                        {copiedToolKey === `${i}-${j}` ? <Check className="h-3 w-3 text-[#b8f6dd]" /> : <Copy className="h-3 w-3" />}
                      </button>
                    )}
                  </summary>
                  {b.args && (
                    <div className="border-t border-white/[0.05] bg-[#080d13] px-3 py-1.5 font-mono text-[10.5px] text-[#7e8c92] break-all">
                      {typeof b.args === "string" ? b.args : JSON.stringify(b.args)}
                    </div>
                  )}
                  {b.out && renderToolOutput(b.name, b.out)}
                </details>
              ))}
              {it.error && <div className="text-[12px] text-[#d99a9a]">{it.error}</div>}
            </div>
          </div>
        ))}
  </>);

  const canLocal = Boolean(native());

  const Switch = (
    <div className="flex shrink-0 border border-white/15 text-[11px]">
      <button type="button" onClick={onChat} className="px-2.5 py-1 text-[#8b989e] hover:text-white">Chat</button>
      <button type="button" className="bg-[#b8f6dd] px-2.5 py-1 text-[#070a0f]">Code</button>
    </div>
  );
  const ready = status === "ready";
  const shownId = viewing ? viewing.chat.device_id : ready ? runningId() : "";
  const tint = machineTint(shownId || null);
  const shownName = viewing ? viewing.chat.device_name : ready ? runningName() : "";
  // the sidebar: every Code chat kept online (all machines), plus this machine's older sessions not uploaded yet
  const here = ready ? runningId() : "";
  const synced = new Set(cloud.filter((c) => c.device_id === here).map((c) => c.session_path));
  const sideList: (Cloud & { local?: boolean })[] = [
    ...cloud,
    ...past.filter((p) => !synced.has(p.path)).map((p) => ({ id: `local:${p.path}`, device_id: here, device_name: runningName(), title: p.title, folder, session_path: p.path, updated_at: new Date(p.mtime).toISOString(), local: true })),
  ].sort((a, z) => Date.parse(z.updated_at) - Date.parse(a.updated_at));
  const showSide = ready || Boolean(token);
  const tidFor = (id: string) => (id === "local" ? ownId.current : id);
  const onlineTargets = [...(native() ? [{ id: "local", name: `${ownName} (this computer)` }] : []), ...(devices || []).map((d) => ({ id: d.id, name: d.name }))];
  useEffect(() => {
    if (!onDevicesChange) return;
    const out: FluidDeviceInfo[] = [
      ...(native() ? [{ id: "local", name: `${ownName} (this computer)`, online: true }] : []),
      ...(devices || []).map((d) => ({ id: d.id, name: d.name, online: true, ...(hwStats[d.id] || {}) })),
    ];
    onDevicesChange(out);
  }, [devices, hwStats, ownName, onDevicesChange]);
  const curTarget = target || (native() ? "local" : "");
  const curT = machineTint(curTarget ? tidFor(curTarget) : null);
  const curName = (onlineTargets.find((d) => d.id === curTarget)?.name || (curTarget ? "Offline machine" : "Pick a computer")).replace(" (this computer)", "");
  const hwLabel = (id: string) => {
    const s = hwStats[id];
    if (!s || (s.ram_free_mb == null && s.disk_free_gb == null)) return "";
    const ram = s.ram_free_mb != null ? (s.ram_free_mb >= 1024 ? `${(s.ram_free_mb / 1024).toFixed(1)}G` : `${s.ram_free_mb}M`) : "";
    const disk = s.disk_free_gb != null ? `${s.disk_free_gb}G` : "";
    return [ram && `${ram} RAM`, disk && `${disk} disk`].filter(Boolean).join(" · ");
  };
  const runOn = (native() || (devices && devices.length > 0)) ? (
    <div className="relative">
      <button type="button" onClick={() => setMenuOpen((o) => !o)} className="flex max-w-[44vw] items-center gap-2 border px-2.5 py-1.5 font-mono text-[11px] text-white hover:bg-white/[0.04]" style={{ borderColor: curT.line, background: curT.soft }} aria-label="Run on" title="Which computer runs Code. Chats from every computer stay in the list.">
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: curT.accent }} />
        <span className="truncate">Run on {curName}</span>
        {fluid.on && <span title={`Fluid continue on (${fluid.mode})`}><Shuffle className="h-3 w-3 shrink-0 text-[#b8f6dd]" /></span>}
        {status === "connecting" && <span className="h-2 w-2 shrink-0 animate-spin rounded-full border-2" style={{ borderColor: curT.accent, borderTopColor: "transparent" }} />}<span className="text-[#65737b]">▾</span>
      </button>
      {menuOpen && <>
        <button type="button" aria-label="Close" className="fixed inset-0 z-40 cursor-default" onClick={() => setMenuOpen(false)} />
        <div className="absolute right-0 top-full z-50 mt-1 w-72 border border-white/10 bg-[#0b1015] py-1 shadow-2xl">
          <div className="px-3 pb-1 pt-1.5 text-[11px] text-[#65737b]">Run Code on</div>
          {onlineTargets.map((d) => { const t = machineTint(tidFor(d.id)); const on = d.id === curTarget; const hw = hwLabel(d.id); return (
            <button key={d.id} type="button" onClick={() => { setMenuOpen(false); if (!on || status !== "ready") pickDevice(d.id); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12.5px] text-white hover:bg-white/[0.05]" style={on ? { background: t.soft } : undefined}>
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: t.accent }} />
              <div className="min-w-0 flex-1">
                <div className="truncate">{d.name}</div>
                {hw && <div className="font-mono text-[10px] text-[#65737b]">{hw}</div>}
              </div>
              {on && <span className="shrink-0 text-[11px]" style={{ color: t.accent }}>running</span>}
            </button>); })}
          {onFluid && (
            <div className="border-t border-white/[0.07] px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[12px] text-white"><Shuffle className="h-3.5 w-3.5 text-[#b8f6dd]" />Fluid continue</span>
                <button type="button" onClick={() => onFluid({ ...fluid, on: !fluid.on })} className={`border px-2 py-0.5 font-mono text-[10px] ${fluid.on ? "border-[#b8f6dd]/60 bg-[#b8f6dd]/10 text-[#b8f6dd]" : "border-white/15 text-[#8b989e]"}`}>{fluid.on ? "On" : "Off"}</button>
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[#7e8c92]">
                <span>Mode: <strong className="text-[#c9d4d8]">{fluid.mode === "order" ? "Priority order" : "Best hardware"}</strong></span>
                {onSettings && <button type="button" onClick={() => { setMenuOpen(false); onSettings(); }} className="text-[#b8f6dd] hover:underline">Configure</button>}
              </div>
            </div>
          )}
          <p className="border-t border-white/[0.06] px-3 pt-2 pb-1.5 text-[11.5px] leading-snug text-[#65737b]">Switching keeps every chat in the list. Open any chat to jump to its computer, or fork it from its ⋯ menu.</p>
        </div>
      </>}
    </div>
  ) : null;
  const shortModelLabel = (id: string) => {
    if (!id) return "Choose a model";
    const found = models.find((m) => m.id === id);
    if (found) return found.name;
    if (id.startsWith("byok/")) {
      const parts = id.split("/");
      return parts.slice(2).join("/") || id;
    }
    return id;
  };
  const modelName = shortModelLabel(model);
  const activeCodeModelId = model || models[0]?.id || "";
  const activeCodeLimit = resolveModelContextWindow(activeCodeModelId, {
    piWindow: viewing ? null : piContextWindow,
    apiMap: modelContextMap,
  });
  const codeContextSnapshot = useMemo(() => {
    const activeItems = viewing ? [...viewing.chat.items, ...viewing.ask] : items;
    return buildCodeContextSnapshot({
      modelId: activeCodeModelId,
      modelName: activeCodeModelId ? shortModelLabel(activeCodeModelId) : "Model",
      limit: activeCodeLimit,
      items: activeItems,
      draftText: input,
      piUsage: viewing ? viewingUsage : piUsage,
      busy: viewing ? asking : busy,
      viewingOffline: Boolean(viewing),
      memoryEnabled: Boolean(memorySettings?.enabled),
      memoryBudget: memorySettings?.contextBudget,
    });
  }, [
    activeCodeModelId,
    activeCodeLimit,
    viewing,
    items,
    input,
    viewingUsage,
    piUsage,
    asking,
    busy,
    memorySettings?.enabled,
    memorySettings?.contextBudget,
    models,
  ]);
  const canCompactCode = status === "ready" && !viewing && items.filter((it) => it.role !== "note").length >= 2;
  const modelSel = (cls: string) => (
    <button type="button" onClick={() => setPicking(true)} className={`${cls} flex items-center gap-1.5 text-left`} aria-label="Model" title="Choose a model">
      <span className="truncate">{modelName}</span><span className="shrink-0 text-[#65737b]">▾</span>
    </button>
  );
  const pickFromBrowser = async (m: CatalogModel) => {
    setPicking(false);
    onRememberModel?.(m);
    await pickModel(m.id);
  };

  let body: React.ReactNode;
  if (viewing) {
    const c = viewing.chat;
    body = (
      <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-8">
        <div className="rounded-[3px] border p-4" style={{ borderColor: tint.line, background: tint.soft }}>
          <div className="text-[14px] text-white">{c.title || "Code chat"}</div>
          <div className="mt-1 text-[12px]" style={{ color: tint.accent }}>Ran on {c.device_name || "another machine"} · {c.folder || "folder unknown"} · {ago(Date.parse(c.updated_at))}</div>
          <p className="mt-3 text-[12.5px] text-[#a9b6b2]">{c.device_name || "That machine"} is offline, so pi can't continue there right now. Continue on another machine (pi starts fresh there and gets this conversation as context; files stay on {c.device_name || "the other machine"}), or ask about it below as a chat.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {onlineTargets.length === 0 && <span className="text-[11.5px] text-[#65737b]">None of your other machines is online.</span>}
            {onlineTargets.map((d) => {
              const t = machineTint(d.id === "local" ? ownId.current : d.id);
              return <button key={d.id} type="button" onClick={() => continueOn(d.id)} className="border px-3 py-1.5 text-[12px] text-white hover:bg-white/5" style={{ borderColor: t.line }}>Continue on <span style={{ color: t.accent }}>{d.name}</span></button>;
            })}
            <button type="button" onClick={() => forgetChat(c)} className="px-2 py-1.5 font-mono text-[10px] text-[#65737b] hover:text-[#d99a9a]">Delete chat</button>
          </div>
        </div>
        {c.items.length === 0 && <p className="text-[12.5px] text-[#8b989e]">Only the title is saved online so far. The conversation itself is on {c.device_name || "that machine"}; it shows here once you open it there.</p>}
        {renderItems(c.items, tint.line)}
        {viewing.ask.length > 0 && <div className="border-t pt-4 text-[11px] text-[#65737b]" style={{ borderColor: tint.line }}>Asking about it · nothing runs</div>}
        {renderItems(viewing.ask, tint.line)}
        {asking && <div className="flex items-center gap-2 text-[11.5px] text-[#8b989e]"><span className="h-2 w-2 animate-spin rounded-full border-2 border-t-transparent" style={{ borderColor: tint.accent, borderTopColor: "transparent" }} />thinking</div>}
        <div ref={endRef} />
      </div>
    );
  } else if (!canLocal && token && status !== "ready" && devices && devices.length > 0) {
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
            <p className="mt-2 text-[11px] text-[#65737b]">Working in {activeFolder}</p>
          </div>
        )}
        {renderItems(items)}
        {busy && <div className="flex items-center gap-2 text-[11.5px] text-[#8b989e]"><span className="h-2 w-2 animate-spin rounded-full border-2 border-[#b8f6dd] border-t-transparent" />pi is working</div>}
        {err && <div className="text-[12px] text-[#d99a9a]">{err} <button type="button" className="underline" onClick={() => connect()}>Reconnect</button></div>}
        <div ref={endRef} />
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 overflow-hidden bg-[#070a0f] font-sans text-slate-100">
      {picking && <Suspense fallback={null}><ModelBrowser mode="modal" token={token} value={model} onClose={() => setPicking(false)} onPick={(m) => { void pickFromBrowser(m); }} pickLabel="Use in Code" /></Suspense>}
      {showList && <button type="button" aria-label="Close sessions" className="absolute inset-0 z-30 bg-black/60 lg:hidden" onClick={() => setShowList(false)} />}
      {showSide && (
        <aside className={`${showList ? "flex" : "hidden"} z-40 w-[84vw] max-w-[320px] shrink-0 select-none flex-col overflow-hidden border-r border-white/[0.07] bg-[#080c10] max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:shadow-2xl lg:flex lg:w-[248px]`}>
          <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-white/[0.07] px-3">
            <div className="flex items-baseline gap-2">
              <span className="text-[11px] text-[#8b989e]">Code</span>
              <span className="text-[11px] text-[#65737b]">{sideList.length}</span>
              {chatKey && <span className="inline-flex items-center gap-0.5 font-mono text-[9.5px] text-[#b8f6dd]/80" title="Code chats are end-to-end encrypted with your wallet key"><Lock className="h-2.5 w-2.5" />E2EE</span>}
            </div>
            <button type="button" onClick={() => setShowList(false)} className="p-1.5 text-[#65737b] transition hover:text-white lg:hidden" aria-label="Hide sessions">×</button>
          </div>
          <div className="border-b border-white/[0.07] p-2">
            <button type="button" disabled={!ready} onClick={() => { setViewing(null); void newSession(); setShowList(false); }} className="flex w-full items-center gap-2 px-2.5 py-2 text-[11px] font-medium text-[#07110d] transition active:scale-[0.99] disabled:opacity-40" style={{ background: ready ? tint.accent : "#b8f6dd" }}>
              <span className="text-[13px] leading-none">+</span><span>New session</span>
            </button>
          </div>
          {/* machines: each has its colour; tap one to run Code there. Chats from every machine stay listed below. */}
          {(native() || (devices && devices.length > 0) || cloud.length > 0) && (
            <div className="border-b border-white/[0.07] px-2 py-2">
              <div className="px-1 pb-1.5 text-[11px] text-[#65737b]">Machines</div>
              <div className="flex flex-wrap gap-1">
                {[...onlineTargets.map((d) => ({ id: d.id, tid: tidFor(d.id), name: d.name.replace(" (this computer)", ""), online: true })),
                  ...[...new Map(cloud.filter((c) => !deviceOnline(c.device_id) && c.device_id).map((c) => [c.device_id, c])).values()].map((c) => ({ id: c.device_id, tid: c.device_id, name: c.device_name || "machine", online: false }))]
                  .map((m) => { const t = machineTint(m.tid); const on = m.online && m.id === curTarget; return (
                    <button key={m.id} type="button" disabled={!m.online} onClick={() => { if (!on || status !== "ready") pickDevice(m.id); }}
                      title={m.online ? (on ? `Code runs on ${m.name}` : `Run Code on ${m.name}`) : `${m.name} is offline. Its chats can still be read and forked.`}
                      className="flex max-w-full items-center gap-1.5 border px-2 py-1 text-[10.5px] transition enabled:hover:text-white disabled:cursor-default"
                      style={{ borderColor: on ? t.accent : t.line, background: on ? t.soft : undefined, color: on ? "#fff" : m.online ? "#c9d4d1" : "#65737b" }}>
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: m.online ? t.accent : "transparent", border: `1px solid ${t.accent}` }} />
                      <span className="truncate">{m.name}</span>
                      {on && status === "connecting" && <span className="h-2 w-2 shrink-0 animate-spin rounded-full border-2" style={{ borderColor: t.accent, borderTopColor: "transparent" }} />}
                    </button>); })}
              </div>
            </div>
          )}
          <div className="flex-1 overflow-y-auto px-2 py-1 text-xs">
            <SideList
              storageKey="vrxl_code_side"
              items={sideList.map((c) => {
                const t = machineTint(c.device_id);
                const on = viewing ? viewing.chat.id === c.id : ready && c.session_path === current && c.device_id === here;
                const online = deviceOnline(c.device_id);
                return {
                  id: c.id, title: c.title || "Untitled", updatedAt: Date.parse(c.updated_at) || 0, pinned: c.pinned, group: c.group,
                  active: on, busy: on && busy, accent: t.accent, line: t.line, soft: t.soft, tooltip: `${c.title}\n${c.device_name} · ${c.folder}`,
                  sub: (
                    <span className="flex items-center gap-1.5 text-[11px]" style={{ color: t.accent }}>
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: online ? t.accent : "transparent", border: `1px solid ${t.accent}` }} />
                      <span className="truncate">{c.device_name || "machine"}</span>
                      <span className="shrink-0 text-[#65737b]">· {ago(Date.parse(c.updated_at))}</span>
                    </span>
                  ),
                };
              })}
              onOpen={(id) => { const c = sideList.find((x) => x.id === id); if (c) void (c.local ? openPast(c.session_path) : openChat(c)); }}
              onPin={(id, pinned) => { const c = sideList.find((x) => x.id === id); if (c) void setMeta(c, { pinned }); }}
              onGroup={(id, group) => { const c = sideList.find((x) => x.id === id); if (c) void setMeta(c, { group }); }}
              actions={(it) => {
                const c = sideList.find((x) => x.id === it.id); if (!c) return [];
                const acts: SideAction[] = [];
                if (onlineTargets.length) {
                  acts.push({ heading: "Fork to" });
                  for (const d of onlineTargets) acts.push({ label: d.name.replace(" (this computer)", "") + (tidFor(d.id) === c.device_id ? " (same machine)" : ""), color: machineTint(tidFor(d.id)).accent, hint: "A new session there that starts from this conversation. The original stays as it is.", onClick: () => void forkTo(c, d.id) });
                }
                if (!c.local) acts.push({ heading: "" }, { label: "Delete chat", danger: true, onClick: () => { if (window.confirm(`Delete “${c.title || "this chat"}” from every device? The session file on ${c.device_name || "its machine"} stays.`)) void forgetChat(c); } });
                return acts;
              }}
              empty={<p className="px-2.5 py-2 text-[11px] text-[#65737b]">No chats yet. Every chat is kept online, encrypted, with the colour of the machine it ran on.</p>}
            />
          </div>
          <div className="space-y-1 border-t border-white/[0.07] bg-[#070a0f]/90 p-2">
            <div className="flex items-center justify-between gap-2 px-1 py-1">
              <span className="truncate text-[11px] text-[#65737b]" title={folder}>{folder || "No folder"}</span>
              <button type="button" onClick={pickFolder} className="shrink-0 text-[11px] text-[#8b989e] transition hover:text-white">Folder</button>
            </div>
            {opts && (
              <div className="space-y-1 px-1 pb-1 text-[11px] text-[#c9d4d8]">
                <label className="flex items-center gap-2"><input type="checkbox" checked={opts.autostart} onChange={(e) => setOpt("autostart", e.target.checked)} />Start at login, minimized</label>
                <label className="flex items-center gap-2" title="Only pi and the connection stay on, so your other devices can use this computer"><input type="checkbox" checked={opts.background} onChange={(e) => setOpt("background", e.target.checked)} />Keep running when closed</label>
                <label className="flex items-center gap-2" title="Your routes' provider calls (ChatGPT plan, API keys) can leave from this computer's connection. Choose the order at Routes."><input type="checkbox" checked={opts.node !== false} onChange={(e) => setOpt("node", e.target.checked)} />Let my routes use this computer</label>
                {opts.node !== false && (
                  <label className="flex items-center gap-2 pl-4 text-[#8b989e]" title="Let your own routes call self-hosted OpenAI-compatible servers (llama.cpp, vLLM, LM Studio, Ollama) on localhost/127.0.0.1. Personal use only — never shared on the public market."><input type="checkbox" checked={Boolean(opts.localModels)} onChange={(e) => setOpt("localModels", e.target.checked)} />Allow self-hosted models here (personal only)</label>
                )}
              </div>
            )}
          </div>
        </aside>
      )}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[#070a0f] transition-[background] duration-500"
        style={shownId ? { background: `radial-gradient(1200px 380px at 50% -120px, ${tint.soft}, transparent 70%), linear-gradient(180deg, ${tint.softer}, transparent 50%), #070a0f` } : undefined}>
        <header className="z-20 hidden h-[52px] shrink-0 select-none items-center justify-between gap-2 border-b bg-[#070a0f]/70 px-3 backdrop-blur-xl lg:flex" style={{ borderColor: shownId ? tint.line : "rgba(255,255,255,0.07)" }}>
          <div className="flex min-w-0 items-center gap-2">
            {Switch}
            {ready && modelSel("max-w-[260px] border border-white/[0.07] bg-[#070a0f] px-2.5 py-1.5 text-[11px] text-[#d7e2de] outline-none hover:border-white/20")}
            {ready && (
              <select value={think} onChange={(e) => pickThink(e.target.value)} className="border border-white/[0.07] bg-[#070a0f] px-2 py-1.5 font-mono text-[11px] text-[#d7e2de] outline-none hover:border-white/20" aria-label="Thinking">
                {LEVELS.map((l) => <option key={l} value={l}>think: {l === "xhigh" ? "max" : l}</option>)}
              </select>
            )}
          </div>
          <div className="flex items-center gap-2">
            {shownName && <span className="flex items-center gap-1.5 text-[11.5px]" style={{ color: tint.accent }}><span className="h-1.5 w-1.5 rounded-full" style={{ background: tint.accent }} />{viewing ? `ran on ${shownName} · offline` : `on ${shownName}`}</span>}
            {runOn}
            {onSettings && (
              <button type="button" onClick={onSettings} className="p-1.5 text-[#8b989e] transition hover:text-white" title="Settings (Memory, Fluid continue, MCP, Schedules)" aria-label="Settings">
                <Settings className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </header>
        <header className="flex h-14 shrink-0 items-center justify-between gap-1 border-b border-white/10 bg-[#070a0f] px-2 lg:hidden">
          {showSide ? <button type="button" onClick={() => setShowList(true)} className="p-2.5 text-[18px] leading-none text-[#d7e2de] active:scale-95" aria-label="Open sessions">☰</button> : <span className="w-2" />}
          <button type="button" onClick={onChat} className="shrink-0 border border-white/15 px-2 py-2 text-[11.5px] text-[#b8f6dd]" aria-label="Switch to Chat">Chat</button>
          {ready && (
            <label className="relative mx-1 flex min-w-0 flex-1 items-center border border-white/15 bg-[#0a0f14]">
              <span className="pointer-events-none shrink-0 pl-2 text-[11px] text-[#65737b]">Model</span>
              {modelSel("h-9 min-w-0 flex-1 appearance-none truncate bg-transparent pl-2 pr-2 font-mono text-[12px] font-semibold text-white outline-none")}
            </label>
          )}
          {runOn}
          {onSettings && (
            <button type="button" onClick={onSettings} className="p-2 text-[#8b989e] active:scale-95" aria-label="Settings">
              <Settings className="h-4 w-4" />
            </button>
          )}
        </header>
        <div className="min-w-0 flex-1 select-text overflow-y-auto px-4 py-6 sm:px-8">{body}</div>
        {(ready || viewing) && (
          <div className="shrink-0 bg-transparent px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2 sm:px-6 sm:pb-4">
            <div className="mx-auto w-full max-w-3xl">
              <div className="relative flex items-end gap-1.5 border bg-[#0d141a] p-1.5 transition sm:p-2" style={{ borderColor: shownId ? tint.line : "rgba(255,255,255,0.09)" }}>
                <textarea value={input} onChange={(e) => setInput(e.target.value)} rows={1} placeholder={viewing ? `Ask about this chat (${viewing.chat.device_name} is offline, nothing runs)…` : busy ? "Steer pi while it works…" : "Message pi…"}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
                  className="max-h-44 min-h-[24px] flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[13.5px] leading-6 text-[#f3f6f5] placeholder-[#65737b] outline-none" />
                {busy && !viewing && (
                  <button type="button" onClick={() => call({ type: "abort" })} className="flex h-8 w-8 shrink-0 items-center justify-center bg-[#d99a9a] text-[#2a1313] transition hover:bg-[#e3b8b8]" title="Stop" aria-label="Stop">
                    <span className="block h-3 w-3 bg-current" />
                  </button>
                )}
                <button type="button" onClick={send} disabled={!input.trim() || asking} style={input.trim() ? { background: tint.accent } : undefined} className={`flex h-8 w-8 shrink-0 items-center justify-center transition ${input.trim() ? "text-[#07110d] hover:brightness-110" : "bg-white/[0.04] text-[#65737b]"}`} title="Send" aria-label="Send">↑</button>
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2 px-1 text-[11px] text-[#65737b]">
                <div className="flex min-w-0 items-center gap-2">
                  <ContextIndicator
                    snapshot={codeContextSnapshot}
                    onCompact={canCompactCode ? () => { void compactNow(); } : undefined}
                    compacting={compacting}
                    compactDisabled={busy}
                    compactError={compactError}
                  />
                  <span className="truncate" title={viewing ? viewing.chat.folder : activeFolder}>{viewing ? viewing.chat.folder : activeFolder}</span>
                </div>
                <span className="shrink-0" style={{ color: tint.accent }}>{viewing ? `ran on ${viewing.chat.device_name} · read only` : runningName()}</span>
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
