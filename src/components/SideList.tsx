// The session list shared by Chat and Code: Pinned first, then your groups, then everything else by date.
// Each row has a ⋯ menu (pin, move to a group, plus the page's own actions); rows can also be dragged onto a group or onto Pinned.
import React, { useEffect, useMemo, useRef, useState } from "react";

export type SideItem = {
  id: string;
  title: string;
  updatedAt: number;
  pinned?: boolean;
  group?: string;
  active?: boolean;
  busy?: boolean;
  done?: boolean;
  accent?: string;   // machine colour (Code); Chat uses mint
  line?: string;
  soft?: string;
  sub?: React.ReactNode;
  icon?: React.ReactNode;
  tooltip?: string;
};
export type SideAction = { label: string; onClick: () => void; danger?: boolean; color?: string; hint?: string } | { heading: string };

type Props = {
  items: SideItem[];
  onOpen: (id: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onGroup: (id: string, group: string) => void;
  actions?: (it: SideItem) => SideAction[];
  storageKey: string;
  empty?: React.ReactNode;
  renderTitle?: (it: SideItem) => React.ReactNode | null;
};

const DAY = 86400000;
const bucket = (t: number) => {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const s = start.getTime();
  if (t >= s) return "Today";
  if (t >= s - DAY) return "Yesterday";
  if (t >= s - 6 * DAY) return "Previous 7 days";
  if (t >= s - 29 * DAY) return "Previous 30 days";
  return "Older";
};
const ORDER = ["Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"];

export default function SideList({ items, onOpen, onPin, onGroup, actions, storageKey, empty, renderTitle }: Props) {
  const [menu, setMenu] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState("");
  const [drop, setDrop] = useState<string | null>(null);
  const [closed, setClosed] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem(`${storageKey}_closed`) || "{}"); } catch { return {}; } });
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { try { localStorage.setItem(`${storageKey}_closed`, JSON.stringify(closed)); } catch {} }, [closed, storageKey]);
  useEffect(() => {
    if (!menu) return;
    const off = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) { setMenu(null); setNaming(false); } };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setMenu(null); setNaming(false); } };
    document.addEventListener("mousedown", off); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", esc); };
  }, [menu]);

  const groups = useMemo(() => [...new Set(items.map((i) => (i.group || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [items]);
  const sections = useMemo(() => {
    const byTime = (a: SideItem, b: SideItem) => b.updatedAt - a.updatedAt;
    const out: { key: string; label: string; kind: "pinned" | "group" | "date"; list: SideItem[] }[] = [];
    const pinned = items.filter((i) => i.pinned).sort(byTime);
    if (pinned.length) out.push({ key: "pin", label: "Pinned", kind: "pinned", list: pinned });
    for (const g of groups) out.push({ key: `g:${g}`, label: g, kind: "group", list: items.filter((i) => !i.pinned && (i.group || "").trim() === g).sort(byTime) });
    const rest = items.filter((i) => !i.pinned && !(i.group || "").trim()).sort(byTime);
    for (const b of ORDER) { const l = rest.filter((i) => bucket(i.updatedAt) === b); if (l.length) out.push({ key: `d:${b}`, label: b, kind: "date", list: l }); }
    return out;
  }, [items, groups]);

  const dropOn = (key: string, e: React.DragEvent) => {
    e.preventDefault(); setDrop(null);
    const id = e.dataTransfer.getData("text/x-side-item");
    if (!id) return;
    const it = items.find((i) => i.id === id);
    if (!it) return;
    if (key === "pin") { if (!it.pinned) onPin(id, true); return; }
    if (it.pinned) onPin(id, false);
    if (key.startsWith("g:")) onGroup(id, key.slice(2));
    else if (it.group) onGroup(id, "");
  };

  const row = (it: SideItem) => {
    const accent = it.accent || "#b8f6dd";
    const titleNode = renderTitle?.(it) ?? <span className="truncate text-[11.5px] font-medium">{it.title || "Untitled"}</span>;
    return (
      <div key={it.id} className="group/row relative" draggable onDragStart={(e) => { e.dataTransfer.setData("text/x-side-item", it.id); e.dataTransfer.effectAllowed = "move"; }}>
        <button type="button" onClick={() => onOpen(it.id)} title={it.tooltip || it.title}
          className={`flex w-full flex-col gap-0.5 border-l-2 py-1.5 pl-2.5 pr-7 text-left transition ${it.active ? "text-white" : "text-[#8b989e] hover:bg-white/[0.025] hover:text-white"}`}
          style={{ borderColor: it.active ? accent : it.line || "transparent", background: it.active ? it.soft || "rgba(255,255,255,0.045)" : undefined }}>
          <span className="flex w-full min-w-0 items-center gap-2">
            {it.icon}
            {it.pinned && <span className="shrink-0 text-[9px]" style={{ color: accent }} aria-label="Pinned">●</span>}
            {titleNode}
            {it.busy ? <span className="ml-auto h-2 w-2 shrink-0 animate-spin rounded-full border-2" style={{ borderColor: accent, borderTopColor: "transparent" }} title="Working" />
              : it.done ? <span className="ml-auto shrink-0 text-[10px]" style={{ color: accent }}>✓</span> : null}
          </span>
          {it.sub}
        </button>
        <button type="button" aria-label="Chat options" onClick={(e) => { e.stopPropagation(); setNaming(false); setMenu(menu === it.id ? null : it.id); }}
          className={`absolute right-0.5 top-1 px-1.5 py-0.5 text-[13px] leading-none text-[#8b989e] transition hover:text-white ${menu === it.id ? "opacity-100" : "opacity-0 group-hover/row:opacity-100 max-lg:opacity-60"}`}>⋯</button>
        {menu === it.id && (
          <div ref={menuRef} className="absolute right-1 top-7 z-50 w-56 border border-white/10 bg-[#0b1015] py-1 font-sans text-[12px] text-[#d7e2de] shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="block w-full px-3 py-1.5 text-left hover:bg-white/[0.05]" onClick={() => { onPin(it.id, !it.pinned); setMenu(null); }}>{it.pinned ? "Unpin" : "Pin to top"}</button>
            <div className="mt-1 border-t border-white/[0.06] px-3 pb-0.5 pt-1.5 font-mono text-[8.5px] uppercase tracking-[0.14em] text-[#65737b]">Group</div>
            {groups.filter((g) => g !== (it.group || "").trim()).map((g) => (
              <button key={g} type="button" className="block w-full truncate px-3 py-1.5 text-left hover:bg-white/[0.05]" onClick={() => { onGroup(it.id, g); setMenu(null); }}>Move to {g}</button>
            ))}
            {it.group && <button type="button" className="block w-full px-3 py-1.5 text-left hover:bg-white/[0.05]" onClick={() => { onGroup(it.id, ""); setMenu(null); }}>Remove from {it.group}</button>}
            {naming ? (
              <form className="flex gap-1 px-2 py-1" onSubmit={(e) => { e.preventDefault(); const n = newName.trim().slice(0, 40); if (n) onGroup(it.id, n); setNaming(false); setNewName(""); setMenu(null); }}>
                <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Group name" className="min-w-0 flex-1 border border-white/15 bg-[#070a0f] px-2 py-1 text-[12px] text-white outline-none focus:border-[#b8f6dd]/50" />
                <button type="submit" className="bg-[#b8f6dd] px-2 text-[11px] text-[#07110d]">Add</button>
              </form>
            ) : (
              <button type="button" className="block w-full px-3 py-1.5 text-left text-[#b8f6dd] hover:bg-white/[0.05]" onClick={() => setNaming(true)}>+ New group</button>
            )}
            {(actions?.(it) || []).map((a, i) => "heading" in a
              ? <div key={i} className="mt-1 border-t border-white/[0.06] px-3 pb-0.5 pt-1.5 font-mono text-[8.5px] uppercase tracking-[0.14em] text-[#65737b]">{a.heading}</div>
              : <button key={i} type="button" title={a.hint} className={`block w-full truncate px-3 py-1.5 text-left hover:bg-white/[0.05] ${a.danger ? "text-[#d99a9a]" : ""}`} style={a.color ? { color: a.color } : undefined} onClick={() => { setMenu(null); a.onClick(); }}>{a.label}</button>)}
          </div>
        )}
      </div>
    );
  };

  if (items.length === 0) return <>{empty}</>;
  return (
    <div className="space-y-1">
      {sections.map((s) => {
        const isClosed = s.kind === "group" && closed[s.key];
        const droppable = s.kind !== "date" || s.key === "d:Today";
        return (
          <div key={s.key}
            onDragOver={droppable ? (e) => { e.preventDefault(); setDrop(s.key); } : undefined}
            onDragLeave={droppable ? () => setDrop((d) => (d === s.key ? null : d)) : undefined}
            onDrop={droppable ? (e) => dropOn(s.key === "d:Today" ? "none" : s.key, e) : undefined}
            className={drop === s.key ? "bg-white/[0.03] outline outline-1 outline-[#b8f6dd]/30" : undefined}>
            <button type="button" disabled={s.kind !== "group"} onClick={() => setClosed((c) => ({ ...c, [s.key]: !c[s.key] }))}
              className="flex w-full items-center justify-between px-2 pb-1 pt-2 font-mono text-[8px] uppercase tracking-[0.14em] text-[#65737b] enabled:hover:text-[#a9b6b2]">
              <span className="flex items-center gap-1.5">{s.kind === "group" && <span className="inline-block w-2 text-[9px]">{isClosed ? "▸" : "▾"}</span>}{s.label}</span>
              <span>{s.list.length}</span>
            </button>
            {!isClosed && (s.list.length ? s.list.map(row) : <div className="px-2.5 py-1 text-[10.5px] text-[#4f5c61]">Drag chats here</div>)}
          </div>
        );
      })}
    </div>
  );
}
