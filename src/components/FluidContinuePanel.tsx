// Shared Fluid Continue configuration panel: auto-failover to another machine when the active Code machine goes offline.
import React from "react";
import { ArrowUp, ArrowDown } from "lucide-react";
import { machineTint } from "../lib/machines";

export interface FluidConfig {
  on: boolean;
  mode: "order" | "hardware";
  order: string[];
}

export interface FluidDeviceInfo {
  id: string;
  name: string;
  online?: boolean;
  ram_free_mb?: number;
  ram_total_mb?: number;
  disk_free_gb?: number;
  cpus?: number;
  busy?: boolean;
}

export const DEFAULT_FLUID: FluidConfig = {
  on: false,
  mode: "hardware",
  order: [],
};

export function scoreDeviceHardware(d: FluidDeviceInfo): number {
  const ram = Math.min(d.ram_free_mb ?? 512, 16384);
  const disk = Math.min((d.disk_free_gb ?? 5) * 256, 8192);
  const cpus = Math.min((d.cpus ?? 2) * 128, 2048);
  const base = ram + disk + cpus;
  return d.busy ? base * 0.45 : base;
}

export function pickFluidFallback(
  fluid: FluidConfig,
  candidates: FluidDeviceInfo[],
  excludeId: string
): FluidDeviceInfo | null {
  const online = candidates.filter((d) => d.online !== false && d.id !== excludeId);
  if (!online.length) return null;
  if (fluid.mode === "order" && fluid.order.length > 0) {
    for (const id of fluid.order) {
      const hit = online.find((d) => d.id === id);
      if (hit) return hit;
    }
  }
  return [...online].sort((a, b) => scoreDeviceHardware(b) - scoreDeviceHardware(a))[0] || null;
}

export const FluidContinuePanel: React.FC<{
  value: FluidConfig;
  onChange: (next: FluidConfig) => void;
  devices: FluidDeviceInfo[];
  compact?: boolean;
}> = ({ value, onChange, devices, compact = false }) => {
  const allIds = [...new Set([...value.order, ...devices.map((d) => d.id)])].filter((id) =>
    devices.length === 0 ? true : devices.some((d) => d.id === id)
  );
  const move = (idx: number, dir: -1 | 1) => {
    const next = [...allIds];
    const swap = idx + dir;
    if (swap < 0 || swap >= next.length) return;
    [next[idx], next[swap]] = [next[swap], next[idx]];
    onChange({ ...value, order: next });
  };

  return (
    <div className={compact ? "space-y-3" : "space-y-5"}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className={compact ? "text-[12px] font-medium text-white" : "text-[13px] font-medium text-white"}>
            Fluid continue
          </div>
          <p className="mt-0.5 max-w-lg text-[11px] leading-relaxed text-[#8b989e]">
            If the machine running Code goes offline mid-task, automatically carry the conversation to your next available machine.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onChange({ ...value, on: !value.on })}
          className={`shrink-0 border px-3 py-1.5 font-mono text-[10px] transition ${
            value.on
              ? "border-[#b8f6dd]/60 bg-[#b8f6dd]/10 text-[#b8f6dd]"
              : "border-white/[0.12] text-[#8b989e] hover:text-white"
          }`}
        >
          {value.on ? "On" : "Off"}
        </button>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        {([
          { id: "hardware", label: "By hardware available", hint: "Picks the idle machine with the most free RAM and disk." },
          { id: "order", label: "Priority order", hint: "Follows your machine order below, top to bottom." },
        ] as const).map((m) => {
          const on = value.mode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => onChange({ ...value, mode: m.id })}
              className={`border px-3 py-2 text-left transition ${
                on
                  ? "border-[#b8f6dd]/60 bg-[#b8f6dd]/[0.07] text-white"
                  : "border-white/[0.08] bg-[#0b1117]/60 text-[#8b989e] hover:text-white"
              }`}
            >
              <div className="text-[11.5px] font-medium">{m.label}</div>
              {!compact && <div className="mt-0.5 text-[10.5px] text-[#65737b]">{m.hint}</div>}
            </button>
          );
        })}
      </div>

      {devices.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-[11px] text-[#65737b]">
            {value.mode === "order" ? "Failover order (top runs first)" : "Live machines ranked by free RAM & disk"}
          </div>
          {(value.mode === "order"
            ? allIds.map((id) => devices.find((d) => d.id === id)!).filter(Boolean)
            : [...devices].sort((a, b) => Number(b.online !== false) - Number(a.online !== false) || scoreDeviceHardware(b) - scoreDeviceHardware(a))
          ).map((d, i) => {
            const t = machineTint(d.id);
            const hw =
              d.ram_free_mb != null || d.disk_free_gb != null
                ? `${d.ram_free_mb != null ? `${d.ram_free_mb >= 1024 ? `${(d.ram_free_mb / 1024).toFixed(1)} GB` : `${d.ram_free_mb} MB`} RAM` : ""}${
                    d.ram_free_mb != null && d.disk_free_gb != null ? " · " : ""
                  }${d.disk_free_gb != null ? `${d.disk_free_gb} GB disk` : ""}`
                : d.online === false
                ? "offline"
                : "checking…";
            return (
              <div
                key={d.id}
                className="flex items-center justify-between gap-2 border border-white/[0.08] bg-[#0b1117] px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="font-mono text-[10px] text-[#65737b]">{i + 1}</span>
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      background: d.online !== false ? t.accent : "transparent",
                      border: `1px solid ${t.accent}`,
                    }}
                  />
                  <span className="truncate text-[12px] text-white">{d.name}</span>
                  {d.busy && <span className="border border-white/10 px-1 font-mono text-[9px] text-[#e8d38a]">busy</span>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-mono text-[10px] text-[#8b989e]">{hw}</span>
                  {value.mode === "order" && (
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                        className="p-1 text-[#8b989e] hover:text-white disabled:opacity-25"
                        aria-label={`Move ${d.name} up`}
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={i === allIds.length - 1}
                        onClick={() => move(i, 1)}
                        className="p-1 text-[#8b989e] hover:text-white disabled:opacity-25"
                        aria-label={`Move ${d.name} down`}
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="border border-dashed border-white/[0.08] px-3 py-3 text-[11px] text-[#65737b]">
          Connect two or more machines (desktop app or headless <span className="font-mono text-[#9aa7ad]">verxl-node</span>) to configure failover order.
        </div>
      )}
    </div>
  );
};
