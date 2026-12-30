// Unified Workspace Settings tab inside Console (Memory, Fluid continue, MCP servers, Scheduled tasks)
// backed by /api/settings so changes sync instantly with Chat, Code, and headless nodes.
import React, { useEffect, useState } from "react";
import { Brain, Clock, RefreshCw, Server, Shuffle, Check } from "lucide-react";
import { MemorySettingsPanel, type MemorySettingsState } from "./MemorySettingsPanel";
import { DEFAULT_FLUID, FluidContinuePanel, type FluidConfig, type FluidDeviceInfo } from "./FluidContinuePanel";

const DEFAULT_MEMORY: MemorySettingsState = {
  enabled: false,
  provider: "honcho",
  urls: ["https://api.honcho.dev"],
  workspace: "default",
  peer: "user",
  aiPeer: "assistant",
  apiKey: "",
  autoRecall: true,
  autoCapture: true,
  includeProfile: true,
  contextBudget: "auto",
  topK: 5,
  dialectic: false,
  captureUrl: "",
};

export const ConsoleSettingsTab: React.FC<{ token: string | null }> = ({ token }) => {
  const [sub, setSub] = useState<"memory" | "fluid" | "mcp" | "schedules">("memory");
  const [loading, setLoading] = useState(true);
  const [savedAt, setSavedAt] = useState<number>(0);
  const [memory, setMemory] = useState<MemorySettingsState>(DEFAULT_MEMORY);
  const [fluid, setFluid] = useState<FluidConfig>(DEFAULT_FLUID);
  const [mcps, setMcps] = useState<{ name: string; url: string }[]>([]);
  const [schedules, setSchedules] = useState<Array<{ id: string; name: string; every_mins: number; cwd: string; prompt: string; enabled: boolean }>>([]);
  const [devices, setDevices] = useState<FluidDeviceInfo[]>([]);
  const [mcpName, setMcpName] = useState("");
  const [mcpUrl, setMcpUrl] = useState("");
  const [schName, setSchName] = useState("");
  const [schMins, setSchMins] = useState(60);
  const [schPrompt, setSchPrompt] = useState("");

  useEffect(() => {
    if (!token) return;
    let dead = false;
    setLoading(true);
    Promise.all([
      fetch("/api/settings", { headers: { Authorization: `Bearer ${token}` } }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/routing/devices", { headers: { Authorization: `Bearer ${token}` } }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ])
      .then(([s, d]: any[]) => {
        if (dead) return;
        const remote = s?.settings;
        if (remote?.memory) setMemory({ ...DEFAULT_MEMORY, ...remote.memory });
        if (remote?.fluid) setFluid({ ...DEFAULT_FLUID, ...remote.fluid });
        if (Array.isArray(remote?.mcpConnections)) setMcps(remote.mcpConnections);
        if (Array.isArray(remote?.schedules)) setSchedules(remote.schedules);
        if (Array.isArray(d?.devices)) {
          setDevices(d.devices.map((x: any) => ({ id: x.id, name: x.name, online: x.online })));
        }
      })
      .finally(() => { if (!dead) setLoading(false); });
    return () => { dead = true; };
  }, [token]);

  const persist = async (patch: { memory?: MemorySettingsState; fluid?: FluidConfig; mcpConnections?: { name: string; url: string }[]; schedules?: any[] }) => {
    if (!token) return;
    const nextMem = patch.memory ?? memory;
    const nextFluid = patch.fluid ?? fluid;
    const nextMcps = patch.mcpConnections ?? mcps;
    const nextSched = patch.schedules ?? schedules;
    try {
      localStorage.setItem("vrxl_memory_settings", JSON.stringify(nextMem));
      localStorage.setItem("vrxl_code_fluid", JSON.stringify(nextFluid));
      localStorage.setItem("vrxl_mcp_connections", JSON.stringify(nextMcps));
      localStorage.setItem("vrxl_schedules", JSON.stringify(nextSched));
    } catch {}
    const r = await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        memory: nextMem,
        fluid: nextFluid,
        mcpConnections: nextMcps,
        schedules: nextSched,
      }),
    }).catch(() => null);
    if (r?.ok) setSavedAt(Date.now());
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-[13px] text-white/50">
        <RefreshCw className="h-4 w-4 animate-spin" /> Loading workspace settings…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.015em] text-white">Workspace settings</h1>
          <p className="mt-1 text-[13.5px] text-white/50">
            Memory, Fluid continue, MCP servers, and scheduled tasks — synced across Chat, Code, and all your machines.
          </p>
        </div>
        {savedAt > 0 && (
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#b8f6dd]">
            <Check className="h-3.5 w-3.5" /> Synced
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5 border-b border-white/[0.07] pb-3">
        {([
          { id: "memory", label: "Memory", Icon: Brain },
          { id: "fluid", label: "Fluid continue", Icon: Shuffle },
          { id: "mcp", label: "MCP servers", Icon: Server },
          { id: "schedules", label: "Schedules", Icon: Clock },
        ] as const).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setSub(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px] transition ${
              sub === id
                ? "border-[#b8f6dd]/50 bg-[#b8f6dd]/10 text-white"
                : "border-white/[0.08] text-white/60 hover:text-white"
            }`}
          >
            <Icon className="h-3.5 w-3.5 text-[#b8f6dd]" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-white/[0.08] bg-[#080c10] p-5 sm:p-6">
        {sub === "memory" && (
          <MemorySettingsPanel
            value={memory}
            token={token}
            onChange={(next) => {
              setMemory(next);
              void persist({ memory: next });
            }}
          />
        )}

        {sub === "fluid" && (
          <FluidContinuePanel
            value={fluid}
            devices={devices}
            onChange={(next) => {
              setFluid(next);
              void persist({ fluid: next });
            }}
          />
        )}

        {sub === "mcp" && (
          <div className="space-y-4">
            <div className="text-[13px] font-medium text-white">Connected MCP servers</div>
            {mcps.length === 0 ? (
              <div className="border border-dashed border-white/[0.09] px-4 py-4 text-[12px] text-[#8b989e]">
                No MCP servers configured yet.
              </div>
            ) : (
              <div className="space-y-1.5">
                {mcps.map((c) => (
                  <div key={c.url} className="flex items-center justify-between gap-3 border border-white/[0.07] bg-[#0b1117] px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-[12px] text-white">{c.name}</div>
                      <div className="truncate font-mono text-[11px] text-[#65737b]">{c.url}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const next = mcps.filter((x) => x.url !== c.url);
                        setMcps(next);
                        void persist({ mcpConnections: next });
                      }}
                      className="text-[11px] text-[#8b989e] hover:text-[#d99a9a]"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.6fr_auto]">
              <input
                value={mcpName}
                onChange={(e) => setMcpName(e.target.value)}
                placeholder="Name (optional)"
                className="border border-white/[0.09] bg-[#0b1117] px-3 py-2 text-[12px] text-white outline-none focus:border-[#b8f6dd]/50"
              />
              <input
                value={mcpUrl}
                onChange={(e) => setMcpUrl(e.target.value)}
                placeholder="https://mcp.example.com/mcp"
                className="border border-white/[0.09] bg-[#0b1117] px-3 py-2 font-mono text-[12px] text-white outline-none focus:border-[#b8f6dd]/50"
              />
              <button
                type="button"
                disabled={!/^https?:\/\//.test(mcpUrl.trim())}
                onClick={() => {
                  const url = mcpUrl.trim();
                  if (!/^https?:\/\//.test(url)) return;
                  const next = [...mcps.filter((x) => x.url !== url), { name: mcpName.trim() || url, url }];
                  setMcps(next);
                  setMcpName("");
                  setMcpUrl("");
                  void persist({ mcpConnections: next });
                }}
                className="border border-[#b8f6dd]/40 px-3 py-2 font-mono text-[11px] text-[#b8f6dd] disabled:opacity-35"
              >
                Add
              </button>
            </div>
          </div>
        )}

        {sub === "schedules" && (
          <div className="space-y-4">
            <div className="text-[13px] font-medium text-white">Scheduled tasks</div>
            <p className="text-[11.5px] text-[#8b989e]">
              Run headlessly on your machines via <span className="font-mono text-[#c9d4d8]">pi -p</span> and unload right after.
            </p>
            {schedules.length > 0 && (
              <div className="space-y-1.5">
                {schedules.map((s) => (
                  <div key={s.id} className="flex items-center justify-between gap-3 border border-white/[0.07] bg-[#0b1117] px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-[12px] text-white">{s.name} · every {s.every_mins}m</div>
                      <div className="truncate text-[11px] text-[#65737b]">{s.prompt}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const next = schedules.filter((x) => x.id !== s.id);
                        setSchedules(next);
                        void persist({ schedules: next });
                      }}
                      className="text-[11px] text-[#8b989e] hover:text-[#d99a9a]"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="space-y-2 border-t border-white/[0.07] pt-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_140px]">
                <input
                  value={schName}
                  onChange={(e) => setSchName(e.target.value)}
                  placeholder="Task name"
                  className="border border-white/[0.09] bg-[#0b1117] px-3 py-2 text-[12px] text-white outline-none focus:border-[#b8f6dd]/50"
                />
                <input
                  type="number"
                  min={1}
                  value={schMins}
                  onChange={(e) => setSchMins(Math.max(1, Number(e.target.value) || 60))}
                  placeholder="Every (mins)"
                  className="border border-white/[0.09] bg-[#0b1117] px-3 py-2 font-mono text-[12px] text-white outline-none focus:border-[#b8f6dd]/50"
                />
              </div>
              <textarea
                rows={2}
                value={schPrompt}
                onChange={(e) => setSchPrompt(e.target.value)}
                placeholder="Prompt for pi to run on schedule…"
                className="w-full border border-white/[0.09] bg-[#0b1117] px-3 py-2 text-[12px] text-white outline-none focus:border-[#b8f6dd]/50"
              />
              <button
                type="button"
                disabled={!schPrompt.trim()}
                onClick={() => {
                  const next = [
                    ...schedules,
                    {
                      id: `sch_${Date.now().toString(36)}`,
                      name: schName.trim() || "Scheduled task",
                      every_mins: schMins,
                      cwd: "",
                      prompt: schPrompt.trim(),
                      enabled: true,
                    },
                  ];
                  setSchedules(next);
                  setSchName("");
                  setSchPrompt("");
                  void persist({ schedules: next });
                }}
                className="border border-[#b8f6dd]/40 px-3 py-1.5 font-mono text-[11px] text-[#b8f6dd] disabled:opacity-35"
              >
                Add schedule
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
