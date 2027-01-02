import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Portal } from "./Portal";
import { formatPct, formatTokens, type ContextSnapshot } from "../lib/contextUsage";

interface ContextIndicatorProps {
  snapshot: ContextSnapshot;
  onCompact?: () => void;
  compacting?: boolean;
  compactDisabled?: boolean;
  compactError?: string | null;
}

function toneFor(percent: number): { stroke: string; text: string; badge: string } {
  if (percent >= 90) {
    return {
      stroke: "#e07a7a",
      text: "text-[#e07a7a]",
      badge: "border-[#e07a7a]/40 bg-[#e07a7a]/10 text-[#f2b3b3]",
    };
  }
  if (percent >= 70) {
    return {
      stroke: "#e5b869",
      text: "text-[#e5b869]",
      badge: "border-[#e5b869]/40 bg-[#e5b869]/10 text-[#f2d6a0]",
    };
  }
  return {
    stroke: "#b8f6dd",
    text: "text-[#9aa7ad]",
    badge: "border-white/[0.12] bg-white/[0.04] text-[#d7e2de]",
  };
}

export const ContextIndicator: React.FC<ContextIndicatorProps> = ({
  snapshot,
  onCompact,
  compacting = false,
  compactDisabled = false,
  compactError = null,
}) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; bottom: number; maxHeight: number }>({
    left: 12,
    bottom: 64,
    maxHeight: 460,
  });

  const clampedPct = Math.max(0, Math.min(100, snapshot.percent));
  const visualPct = snapshot.used > 0 ? Math.max(2.5, clampedPct) : 0;
  const tone = toneFor(snapshot.percent);

  // SVG ring geometry
  const radius = 6.25;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - visualPct / 100);

  const updatePos = () => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const popW = Math.min(344, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - popW - 12));
    const bottom = Math.max(12, window.innerHeight - rect.top + 8);
    const maxHeight = Math.max(220, Math.min(500, rect.top - 16));
    setPos({ left, bottom, maxHeight });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
    const onResize = () => updatePos();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const tooltip = `${formatTokens(snapshot.used)} / ${formatTokens(snapshot.limit)} tokens (${formatPct(snapshot.percent, true)} used · ${formatTokens(snapshot.left)} left) · ${snapshot.source === "actual" ? "Reported" : "Estimated"} · Click for breakdown`;

  const freePct = Math.max(0, (snapshot.left / Math.max(1, snapshot.limit)) * 100);
  const barScale = Math.max(snapshot.limit, snapshot.used, 1);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={tooltip}
        aria-expanded={open}
        aria-label={`Context usage ${formatPct(snapshot.percent)}`}
        className={`inline-flex shrink-0 items-center gap-1.5 border px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition ${
          open
            ? "border-white/20 bg-white/[0.06] text-white"
            : "border-transparent bg-transparent hover:border-white/[0.1] hover:bg-white/[0.04] hover:text-[#d7e2de]"
        } ${tone.text}`}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          className="shrink-0 -rotate-90"
          aria-hidden="true"
        >
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth="1.75"
          />
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke={tone.stroke}
            strokeWidth="1.75"
            strokeLinecap="butt"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            className="transition-[stroke-dashoffset,stroke] duration-200"
          />
        </svg>
        <span className="hidden sm:inline">
          {formatTokens(snapshot.used)} / {formatTokens(snapshot.limit)}
        </span>
        <span className="hidden sm:inline text-[#526068]">·</span>
        <span className={snapshot.percent >= 70 ? tone.text : "text-[#c9d4d8]"}>
          {formatPct(snapshot.percent)}
        </span>
      </button>

      {open && (
        <Portal>
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Context breakdown"
            style={{ left: pos.left, bottom: pos.bottom, maxHeight: pos.maxHeight }}
            className="fixed z-[110] w-[min(344px,calc(100vw-24px))] overflow-y-auto border border-white/[0.14] bg-[#0a0f14] text-[#d7e2de] shadow-2xl"
          >
            {/* Header */}
            <div className="border-b border-white/[0.08] px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-[12px] font-medium text-white">Context window</span>
                  <span
                    className={`border px-1.5 py-px font-mono text-[9.5px] ${
                      snapshot.source === "actual"
                        ? "border-[#b8f6dd]/35 bg-[#b8f6dd]/10 text-[#b8f6dd]"
                        : "border-white/[0.12] bg-white/[0.03] text-[#8b989e]"
                    }`}
                  >
                    {snapshot.source === "actual" ? "Actual" : "Estimated"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="p-0.5 text-[#65737b] transition hover:text-white"
                  aria-label="Close context breakdown"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div
                className="mt-0.5 truncate font-mono text-[10.5px] text-[#7e8c92]"
                title={snapshot.modelId}
              >
                {snapshot.modelName}
              </div>

              <div className="mt-2 flex items-baseline justify-between gap-2 font-mono tabular-nums">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[13px] font-medium text-white">
                    {formatTokens(snapshot.used)}
                  </span>
                  <span className="text-[11px] text-[#65737b]">
                    / {formatTokens(snapshot.limit)} tokens
                  </span>
                  <span className={`ml-0.5 border px-1 py-px text-[10px] ${tone.badge}`}>
                    {formatPct(snapshot.percent, true)}
                  </span>
                </div>
                <span
                  className={`shrink-0 text-[11px] ${
                    snapshot.overflow > 0 ? "text-[#e07a7a]" : "text-[#9aa7ad]"
                  }`}
                >
                  {snapshot.overflow > 0
                    ? `+${formatTokens(snapshot.overflow)} over`
                    : `${formatTokens(snapshot.left)} left`}
                </span>
              </div>

              {/* Stacked horizontal usage bar */}
              <div
                className="mt-2 flex h-2 w-full overflow-hidden bg-white/[0.07]"
                aria-hidden="true"
              >
                {snapshot.categories.map((c) => {
                  if (c.tokens <= 0) return null;
                  const widthPct = (c.tokens / barScale) * 100;
                  return (
                    <div
                      key={c.id}
                      style={{
                        width: `${widthPct}%`,
                        backgroundColor: c.color,
                        minWidth: "2px",
                      }}
                      title={`${c.label}: ${formatTokens(c.tokens)} tokens`}
                    />
                  );
                })}
              </div>

              {snapshot.cachedTokens != null && snapshot.cachedTokens > 0 && (
                <div className="mt-1.5 font-mono text-[10px] text-[#7e8c92]">
                  {formatTokens(snapshot.cachedTokens)} cached prompt tokens on last turn
                </div>
              )}
            </div>

            {/* Category breakdown rows */}
            <div className="divide-y divide-white/[0.04] px-3.5 py-1.5">
              {snapshot.categories.map((c) => {
                const catPct = (c.tokens / Math.max(1, snapshot.limit)) * 100;
                const empty = c.tokens <= 0;
                return (
                  <div
                    key={c.id}
                    className={`flex items-center justify-between gap-2 py-1 text-[11.5px] ${
                      empty ? "text-[#58666e]" : "text-[#d7e2de]"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-[2px]"
                        style={{
                          backgroundColor: c.color,
                          opacity: empty ? 0.28 : 1,
                        }}
                      />
                      <span className="truncate">{c.label}</span>
                      {c.detail && (
                        <span className="shrink-0 font-mono text-[10px] text-[#65737b]">
                          · {c.detail}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-baseline gap-2.5 font-mono text-[11px] tabular-nums">
                      <span className={empty ? "text-[#526068]" : "text-[#e5eeea]"}>
                        {formatTokens(c.tokens)}
                      </span>
                      <span className="w-10 text-right text-[10.5px] text-[#65737b]">
                        {formatPct(catPct, true)}
                      </span>
                    </div>
                  </div>
                );
              })}

              {/* Free space row */}
              <div className="flex items-center justify-between gap-2 py-1 text-[11.5px] text-[#9aa7ad]">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="h-2 w-2 shrink-0 rounded-[2px] border border-white/20 bg-white/[0.05]" />
                  <span>Free space</span>
                </div>
                <div className="flex shrink-0 items-baseline gap-2.5 font-mono text-[11px] tabular-nums">
                  <span className="text-[#c9d4d8]">{formatTokens(snapshot.left)}</span>
                  <span className="w-10 text-right text-[10.5px] text-[#65737b]">
                    {formatPct(freePct, true)}
                  </span>
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="space-y-1.5 border-t border-white/[0.08] bg-[#070b10] px-3.5 py-2.5 text-[10.5px] leading-snug text-[#7e8c92]">
              <div>
                {snapshot.source === "actual"
                  ? "Anchored to reported tokens from last turn (+ live draft)."
                  : "Estimated (~4 chars/token) · updates with reported usage after reply."}
              </div>
              <div className="text-[#65737b]">
                {snapshot.compactionNote}
                {snapshot.compactionSaved && snapshot.compactionSaved > 0
                  ? ` Saved ~${formatTokens(snapshot.compactionSaved)} tokens.`
                  : ""}
              </div>
              {onCompact && (
                <div className="pt-1">
                  <button
                    type="button"
                    disabled={compactDisabled || compacting}
                    onClick={() => onCompact()}
                    className="w-full border border-white/[0.14] bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11px] text-[#d7e2de] transition hover:border-[#b8f6dd]/40 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {compacting ? "Compacting context…" : "Compact context now"}
                  </button>
                  {compactError && (
                    <div className="mt-1 text-[10.5px] text-[#e07a7a]">{compactError}</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </Portal>
      )}
    </>
  );
};
