// Lightweight shared-model price sparkline and 30-day OpenRouter-style history chart.
// Extracted from SharePage.tsx so ModelBrowser doesn't pull the entire SharePage bundle into Chat/Code.
import React, { useState } from "react";

export type PricePoint = { at: string; price_in: number; price_out: number; providers: number };

const MINT = "#b8f6dd";

export const fmtUsdPrice = (v: number | null | undefined, d = 3) => {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  const n = Number(v);
  return `$${n.toFixed(n < 0.01 && n > 0 ? 4 : d)}`;
};

export const Spark: React.FC<{ pts: PricePoint[]; now: number }> = ({ pts, now }) => {
  const safeNow = Number.isFinite(now) ? now : 0;
  const vals = pts.length >= 2 ? pts.map((p) => Number(p.price_out) || 0) : [safeNow, safeNow];
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || hi * 0.2 || 1;
  const d = vals
    .map((v, i) => `${i ? "L" : "M"}${(i / (vals.length - 1)) * 100},${28 - ((v - lo) / span) * 24 - 2}`)
    .join(" ");
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-7 w-full" aria-hidden>
      <path d={`${d} L100,30 L0,30 Z`} fill="rgba(184,246,221,0.08)" />
      <path
        d={d}
        fill="none"
        stroke={MINT}
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
        strokeDasharray={pts.length >= 2 ? undefined : "3 3"}
      />
    </svg>
  );
};

export const PriceChart: React.FC<{
  m: { name: string; history: PricePoint[]; market_in: number; market_out: number; online: number };
}> = ({ m }) => {
  const [hover, setHover] = useState<number | null>(null);
  const pts: PricePoint[] = m.history.length
    ? m.history
    : [{ at: new Date().toISOString(), price_in: m.market_in || 0, price_out: m.market_out || 0, providers: m.online || 0 }];
  const W = 640, H = 200, P = { l: 48, r: 12, t: 12, b: 26 };
  const t0 = Date.parse(pts[0].at) || Date.now() - 3600e3;
  const t1 = Math.max(Date.parse(pts[pts.length - 1].at) || t0, t0 + 3600e3);
  const hi = Math.max(...pts.map((p) => Math.max(Number(p.price_out) || 0, Number(p.price_in) || 0))) * 1.15 || 1;
  const maxProv = Math.max(1, ...pts.map((p) => Number(p.providers) || 0));
  const x = (t: string) => P.l + (((Date.parse(t) || t0) - t0) / (t1 - t0)) * (W - P.l - P.r);
  const y = (v: number) => H - P.b - ((Number(v) || 0) / hi) * (H - P.t - P.b);
  const line = (k: "price_in" | "price_out") =>
    pts
      .map((p, i) => `${i ? "L" : "M"}${pts.length === 1 ? (i ? W - P.r : P.l) : x(p.at)},${y(p[k])}`)
      .join(" ") + (pts.length === 1 ? ` L${W - P.r},${y(pts[0][k])}` : "");
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => hi * f);
  const hp = hover != null ? pts[hover] : null;
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`${m.name} price history`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          let best = 0;
          let bd = Infinity;
          pts.forEach((p, i) => {
            const dd = Math.abs(x(p.at) - px);
            if (dd < bd) {
              bd = dd;
              best = i;
            }
          });
          setHover(best);
        }}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.06)" />
            <text x={P.l - 6} y={y(v) + 3} textAnchor="end" fontSize="9" fill="#65737b" fontFamily="monospace">
              ${v.toFixed(v < 0.1 ? 3 : 2)}
            </text>
          </g>
        ))}
        {pts.map((p, i) => (
          <rect
            key={i}
            x={(pts.length === 1 ? P.l : x(p.at)) - 2}
            width={4}
            y={H - P.b - ((Number(p.providers) || 0) / maxProv) * 30}
            height={((Number(p.providers) || 0) / maxProv) * 30}
            fill="rgba(154,184,217,0.25)"
          />
        ))}
        <path d={line("price_in")} fill="none" stroke="#9ab8d9" strokeWidth="1.5" />
        <path d={line("price_out")} fill="none" stroke={MINT} strokeWidth="2" />
        {hp && <line x1={x(hp.at)} x2={x(hp.at)} y1={P.t} y2={H - P.b} stroke="rgba(255,255,255,0.25)" strokeDasharray="2 3" />}
        <text x={P.l} y={H - 8} fontSize="9" fill="#65737b" fontFamily="monospace">
          {new Date(t0).toLocaleDateString()}
        </text>
        <text x={W - P.r} y={H - 8} textAnchor="end" fontSize="9" fill="#65737b" fontFamily="monospace">
          {pts.length > 1 ? new Date(t1).toLocaleDateString() : "now"}
        </text>
      </svg>
      <div className="mt-1 flex flex-wrap gap-4 text-[11.5px] text-[#8b989e]">
        <span><span className="mr-1 inline-block h-[2px] w-3 align-middle" style={{ background: MINT }} />output / 1M</span>
        <span><span className="mr-1 inline-block h-[2px] w-3 align-middle bg-[#9ab8d9]" />input / 1M</span>
        <span><span className="mr-1 inline-block h-2 w-2 align-middle bg-[#9ab8d9]/30" />people sharing</span>
        {hp ? (
          <span className="text-white">
            {new Date(hp.at).toLocaleString()} · {fmtUsdPrice(hp.price_in)} in · {fmtUsdPrice(hp.price_out)} out · {hp.providers} sharing
          </span>
        ) : (
          m.history.length < 2 && <span>History builds up hour by hour while people share it.</span>
        )}
      </div>
    </div>
  );
};
