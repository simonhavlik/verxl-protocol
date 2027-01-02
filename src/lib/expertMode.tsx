// Casual ("Simple" · pick by smartness) vs Expert (exact models) mode toggle,
// persisted in localStorage and synced live across Chat, ModelBrowser, and SharePage.
import React, { useCallback, useEffect, useState } from "react";
import { SMARTNESS_TIERS, type SmartnessLevel, type SmartnessTier } from "../../functions/api/lib/localModels";

const STORAGE_KEY = "vrxl_expert_mode";
const EVENT_NAME = "verxl:expert-mode";

export function readExpertMode(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeExpertMode(expert: boolean): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, expert ? "1" : "0");
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: expert }));
  } catch {}
}

export function useExpertMode(): [boolean, (next: boolean) => void] {
  const [expert, setExpert] = useState<boolean>(readExpertMode);
  useEffect(() => {
    const onCustom = (e: Event) => {
      const detail = (e as CustomEvent<boolean>).detail;
      if (typeof detail === "boolean") setExpert(detail);
      else setExpert(readExpertMode());
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setExpert(e.newValue === "1");
    };
    window.addEventListener(EVENT_NAME, onCustom);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT_NAME, onCustom);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  const update = useCallback((next: boolean) => {
    setExpert(next);
    writeExpertMode(next);
  }, []);
  return [expert, update];
}

export const TIER_COLORS: Record<SmartnessTier, { text: string; bg: string; border: string; bar: string }> = {
  quick: { text: "text-[#9ab8d9]", bg: "bg-[#9ab8d9]/10", border: "border-[#9ab8d9]/30", bar: "#9ab8d9" },
  balanced: { text: "text-[#b8f6dd]", bg: "bg-[#b8f6dd]/10", border: "border-[#b8f6dd]/30", bar: "#b8f6dd" },
  smart: { text: "text-[#e8d38a]", bg: "bg-[#e8d38a]/10", border: "border-[#e8d38a]/30", bar: "#e8d38a" },
  flagship: { text: "text-[#d5b8f6]", bg: "bg-[#d5b8f6]/10", border: "border-[#d5b8f6]/35", bar: "#d5b8f6" },
};

export const SmartnessMeter: React.FC<{ level: SmartnessLevel; tier?: SmartnessTier; compact?: boolean }> = ({
  level,
  tier,
  compact = false,
}) => {
  const info = tier ? SMARTNESS_TIERS.find((t) => t.id === tier) : SMARTNESS_TIERS.find((t) => t.level === level);
  const color = TIER_COLORS[info?.id || "balanced"].bar;
  return (
    <span
      className="inline-flex items-end gap-[2px]"
      aria-label={`Smartness level ${level} of 4 (${info?.label || ""})`}
      title={info ? `${info.short} · ${info.label}: ${info.blurb}` : `Level ${level}`}
    >
      {([1, 2, 3, 4] as const).map((n) => (
        <span
          key={n}
          className="inline-block rounded-[1px]"
          style={{
            width: compact ? 3 : 3.5,
            height: compact ? 4 + n * 2 : 5 + n * 2.5,
            background: n <= level ? color : "rgba(255,255,255,0.14)",
          }}
        />
      ))}
    </span>
  );
};

export const SmartnessBadge: React.FC<{ tier: SmartnessTier; level: SmartnessLevel; compact?: boolean }> = ({
  tier,
  level,
  compact = false,
}) => {
  const info = SMARTNESS_TIERS.find((t) => t.id === tier);
  const style = TIER_COLORS[tier];
  if (!info) return null;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 border px-1.5 py-0.5 font-mono text-[10px] leading-none ${style.bg} ${style.border} ${style.text}`}
      title={`${info.short} · ${info.label}: ${info.blurb}`}
    >
      <SmartnessMeter level={level} tier={tier} compact />
      <span>{compact ? info.label : `${info.short} · ${info.label}`}</span>
    </span>
  );
};

export const ExpertModeToggle: React.FC<{
  expert: boolean;
  onChange: (next: boolean) => void;
  compact?: boolean;
}> = ({ expert, onChange, compact = false }) => (
  <div
    className="inline-flex items-center border border-white/15 bg-[#070a0f] p-0.5 text-[11px]"
    role="group"
    aria-label="Model selection mode"
  >
    <button
      type="button"
      onClick={() => onChange(false)}
      className={`px-2.5 py-1 transition ${
        !expert ? "bg-[#b8f6dd] font-medium text-[#07110d]" : "text-[#8b989e] hover:text-white"
      }`}
      title="Pick community-shared models by smartness level (Quick, Balanced, Smart, Max)"
    >
      {compact ? "Simple" : "Pick by smartness"}
    </button>
    <button
      type="button"
      onClick={() => onChange(true)}
      className={`px-2.5 py-1 transition ${
        expert ? "bg-[#b8f6dd] font-medium text-[#07110d]" : "text-[#8b989e] hover:text-white"
      }`}
      title="Inspect and pick exact open-weight model IDs, parameters, and VRAM requirements"
    >
      {compact ? "Expert" : "I'm an expert"}
    </button>
  </div>
);
