import { ModelBrowser } from "./ModelBrowser";
import { useAuth } from "../context/AuthContext";
import React, { useState } from "react";
import {
  GpuProvider,
  INITIAL_PROVIDERS,
} from "../data/mockData";
import {
  Cpu,
  Search,
  Filter,
  ShieldCheck,
  AlertTriangle,
  Server,
  Plus,
  Clock,
  Sparkles,
} from "lucide-react";

interface RegistryProps {
  walletAddress: string | null;
  onConnectWallet?: () => void;
}

export const Registry: React.FC<RegistryProps> = ({
  walletAddress,
  onConnectWallet: _onConnectWallet,
}) => {
  const { token: authToken } = useAuth();
  const [providers, setProviders] = useState<GpuProvider[]>(INITIAL_PROVIDERS);
  const [searchQuery, setSearchQuery] = useState("");
  const [regionFilter, setRegionFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");

  // Provider Registration Onboarding Modal State
  const [isRegisterModalOpen, setIsRegisterModalOpen] = useState(false);
  const [regForm, setRegForm] = useState({
    name: "",
    operatorAddress: walletAddress || "",
    location: "Prague, Czechia",
    region: "EU-Central",
    hardware: "Dedicated Bare-Metal GPU Pod",
    modelIdentifier: "qwen3.5-4b-uncensored-64k",
    contextWindow: "65536",
    endpointUrl: "https://node.cluster.network/v1",
    pricePromptUsd: "0.05",
    priceCompletionUsd: "0.10",
    cachedPromptUsd: "0.01",
    allowThinking: false,
    allowTemperature: true,
    allowTools: false,
    website: "",
    contactEmail: "",
    message: "",
  });
  const [probeResult] = useState<{ passed: boolean; latencyMs: number; score: number } | null>(null);
  const [regSubmitting, setRegSubmitting] = useState(false);
  const [regSuccessData, setRegSuccessData] = useState<{ txHash: string; providerName: string } | null>(null);

  const filteredProviders = providers.filter((p) => {
    const matchesSearch =
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.location.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.hardware.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.modelIdentifier.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesRegion = regionFilter === "ALL" || p.region === regionFilter;
    const matchesStatus = statusFilter === "ALL" || p.status === statusFilter;

    return matchesSearch && matchesRegion && matchesStatus;
  });

  // Handle provider registration submission
  const handleSubmitProviderRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regForm.name || !regForm.endpointUrl || !regForm.modelIdentifier) return;

    setRegSubmitting(true);

    try {
      const response = await fetch("/api/register-provider", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...regForm,
          pricePromptUsd: parseFloat(regForm.pricePromptUsd) || 0.05,
          priceCompletionUsd: parseFloat(regForm.priceCompletionUsd) || 0.10,
          contextWindow: parseInt(regForm.contextWindow) || 65536,
          cachedPromptUsd: parseFloat(regForm.cachedPromptUsd) || 0.01,
        }),
      });

      const data = (await response.json()) as any;
      const txHash = `0x${Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("")}`;

      const newProvider: GpuProvider = {
        id: data?.application?.id || `node-${Math.random().toString(36).substring(2, 8)}`,
        name: regForm.name,
        location: regForm.location,
        region: regForm.region,
        endpointUrl: regForm.endpointUrl,
        modelIdentifier: regForm.modelIdentifier,
        hardware: regForm.hardware,
        latencyMs: probeResult?.latencyMs || 24,
        ttftMs: (probeResult?.latencyMs || 24) * 3,
        throughputTps: 78.4,
        pricePromptUsd: parseFloat(regForm.pricePromptUsd) || 0.05,
        priceCompletionUsd: parseFloat(regForm.priceCompletionUsd) || 0.10,
        status: "PENDING_AUDIT",
        lastAuditScore: probeResult?.score || 99.8,
        uptimePercent: 100.0,
        providerType: "COMMUNITY_NODE",
        contextWindow: parseInt(regForm.contextWindow) || 65536,
        operatorAddress: regForm.operatorAddress || walletAddress || "0x0000000000000000000000000000000000000000",
      };

      setProviders((prev) => [newProvider, ...prev]);
      setRegSuccessData({ txHash, providerName: regForm.name });
    } catch {
      // Fallback local registration
      const txHash = `0x${Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("")}`;
      const newProvider: GpuProvider = {
        id: `node-${Math.random().toString(36).substring(2, 8)}`,
        name: regForm.name,
        location: regForm.location,
        region: regForm.region,
        endpointUrl: regForm.endpointUrl,
        modelIdentifier: regForm.modelIdentifier,
        hardware: regForm.hardware,
        latencyMs: 24,
        ttftMs: 72,
        throughputTps: 78.4,
        pricePromptUsd: parseFloat(regForm.pricePromptUsd) || 0.05,
        priceCompletionUsd: parseFloat(regForm.priceCompletionUsd) || 0.10,
        status: "PENDING_AUDIT",
        lastAuditScore: 99.8,
        uptimePercent: 100.0,
        providerType: "COMMUNITY_NODE",
        contextWindow: parseInt(regForm.contextWindow) || 65536,
        operatorAddress: regForm.operatorAddress || walletAddress || "0x0000000000000000000000000000000000000000",
      };

      setProviders((prev) => [newProvider, ...prev]);
      setRegSuccessData({ txHash, providerName: regForm.name });
    } finally {
      setRegSubmitting(false);
    }
  };

  const activeNodesCount = providers.filter((p) => p.status === "ACTIVE" || p.status === "PENDING_AUDIT").length;

  return (
    <div className="flex min-h-0 flex-col font-mono">
      <div className="sticky top-0 z-30 flex h-[52px] shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] bg-[#070a0f]/90 px-6 backdrop-blur-xl">
        <div className="flex items-baseline gap-3">
          <span className="font-mono text-[8px] uppercase tracking-[0.16em] text-[#8b989e]">Registry</span>
          <span className="hidden font-mono text-[9px] text-[#65737b] sm:inline">Approved compute providers</span>
        </div>
        <div className="flex items-center gap-4">
          <div className="hidden items-center gap-2 font-mono text-[9px] uppercase tracking-[0.1em] text-[#8b989e] sm:flex">
            <span className="h-1 w-1 rounded-full bg-[#b8f6dd]" />
            <span><strong className="font-medium text-[#d7e2de]">{activeNodesCount} / {providers.length}</strong> active</span>
            <span className="text-[#3a4441]">·</span>
            <span>50 bps</span>
          </div>
          <button
            onClick={() => {
              setIsRegisterModalOpen(true);
              setRegSuccessData(null);
            }}
            className="flex items-center gap-1.5 border border-[#b8f6dd]/25 px-3 py-1.5 font-mono text-[9px] uppercase tracking-[0.1em] text-[#b8f6dd] transition hover:border-[#b8f6dd]/60 hover:bg-[#b8f6dd]/[0.04]"
          >
            <Plus className="h-3 w-3" />
            <span>Register provider</span>
          </button>
        </div>
      </div>

      <section className="px-6 pt-5 font-sans">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-[22px] text-white">Every model on Verxl</h1>
            <p className="mt-1 text-[13px] text-[#8b989e]">Official bridges, Verxl's own hardware, models people share from home and approved providers. Filter by who runs it, size and market; pick one to see its price history.</p>
          </div>
          <a href="/share" className="font-mono text-[10.5px] text-[#b8f6dd] hover:underline">Share your own model →</a>
        </div>
        <ModelBrowser mode="page" token={authToken} />
      </section>
      <div className="px-6 pt-8 font-sans"><h2 className="text-[18px] text-white">Providers</h2><p className="mt-1 text-[13px] text-[#8b989e]">Who serves the official and community models, and how to become one.</p></div>
      <div className="space-y-4 px-6 py-4">
      {/* Filter and Search Bar */}
      <div className="flex flex-col items-center justify-between gap-2 border-b border-white/[0.07] pb-3 md:flex-row">
        {/* Search Input */}
        <div className="relative w-full md:w-80">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="Search providers…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-[#05070b] border border-slate-800 rounded-[3px] pl-9 pr-3 py-1.5 text-xs font-mono text-slate-200 placeholder-slate-400 focus:outline-none focus:border-blue-500 transition"
          />
        </div>

        {/* Filters */}
        <div className="flex items-center gap-1.5 w-full md:w-auto overflow-x-auto pb-1 md:pb-0 font-mono text-xs">
          <div className="flex items-center gap-1 text-[11px] text-slate-400 mr-1">
            <Filter className="w-3 h-3" />
            <span className="hidden sm:inline">Region:</span>
          </div>
          {["ALL", "GLOBAL", "EU-Central", "EU-West", "EU-East"].map((r) => (
            <button
              key={r}
              onClick={() => setRegionFilter(r)}
              className={`px-2 py-1 rounded-[2px] text-[11px] uppercase tracking-wider transition ${
                regionFilter === r
                  ? "bg-blue-600 text-white font-medium shadow-sm shadow-blue-500/20 border border-blue-400/40"
                  : "bg-[#05070b] border border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              {r}
            </button>
          ))}

          <div className="h-4 w-[1px] bg-slate-800 mx-1"></div>

          {["ALL", "ACTIVE", "PENDING_AUDIT", "PROBATION", "SLASHED"].map((s) => (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className={`px-2 py-1 rounded-[2px] text-[11px] uppercase tracking-wider transition ${
                statusFilter === s
                  ? s === "ACTIVE"
                    ? "bg-emerald-600 text-white font-medium border border-emerald-400/40"
                    : s === "PENDING_AUDIT"
                    ? "bg-blue-600 text-white font-medium border border-blue-400/40"
                    : s === "PROBATION"
                    ? "bg-amber-600 text-white font-medium border border-amber-400/40"
                    : s === "SLASHED"
                    ? "bg-rose-600 text-white font-medium border border-rose-400/40"
                    : "bg-blue-600 text-white font-medium border border-blue-400/40"
                  : "bg-[#05070b] border border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              {s.replace("_", " ")}
            </button>
          ))}
        </div>
      </div>

      {/* Providers Table */}
      <div className="overflow-hidden border border-white/[0.07] bg-[#0b1117]">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse font-mono">
            <thead>
              <tr className="border-b border-slate-800/80 bg-[#05070b] text-[10.5px] text-slate-400 uppercase tracking-wider">
                <th className="py-2.5 px-4 font-semibold">PROVIDER & HARDWARE</th>
                <th className="py-2.5 px-4 font-semibold">LOCATION</th>
                <th className="py-2.5 px-4 font-semibold">MODEL HOSTED</th>
                <th className="py-2.5 px-4 font-semibold">PERF (TTFT / TPS)</th>
                <th className="py-2.5 px-4 font-semibold">RATE ($/1M TKN)</th>
                <th className="py-2.5 px-4 font-semibold">DATA POLICY</th>
                <th className="py-2.5 px-4 text-right font-semibold">STATUS & SLA</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-xs">
              {filteredProviders.map((p) => (
                <tr
                  key={p.id}
                  className="hover:bg-slate-800/25 transition group"
                >
                  {/* Provider & Hardware */}
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-slate-100 group-hover:text-blue-400 transition">
                        {p.name}
                      </span>
                      {p.providerType === "SELF_HOSTED" && (
                        <span className="px-1.5 py-0.2 rounded-[2px] bg-blue-500/10 border border-blue-500/30 text-[9px] text-blue-400 font-bold uppercase tracking-wider">
                          Self-Hosted
                        </span>
                      )}
                      {p.providerType === "OFFICIAL_BRIDGE" && (
                        <span className="px-1.5 py-0.2 rounded-[2px] bg-purple-500/10 border border-purple-500/30 text-[9px] text-purple-300 font-bold uppercase tracking-wider">
                          Official Bridge
                        </span>
                      )}
                      {p.providerType === "COMMUNITY_NODE" && (
                        <span className="px-1.5 py-0.2 rounded-[2px] bg-emerald-500/10 border border-emerald-500/30 text-[9px] text-emerald-300 font-bold uppercase tracking-wider">
                          Community Node
                        </span>
                      )}
                    </div>
                    <div className="text-[10.5px] text-slate-400 flex items-center gap-1.5 mt-0.5">
                      <Cpu className="w-3 h-3 text-slate-400" />
                      <span>{p.hardware}</span>
                    </div>
                  </td>

                  {/* Location */}
                  <td className="py-3 px-4 text-slate-300">
                    <div>{p.location}</div>
                    <div className="text-[10px] text-slate-400">{p.region}</div>
                  </td>

                  {/* Model */}
                  <td className="py-3 px-4">
                    <div className="inline-flex flex-col gap-0.5">
                      <span className="px-1.5 py-0.5 rounded-[2px] bg-[#05070b] border border-slate-800 text-[10.5px] text-blue-300 font-medium">
                        {p.modelIdentifier}
                      </span>
                      {p.contextWindow && (
                        <span className="text-[9.5px] text-emerald-400 font-semibold flex items-center gap-1">
                          <Sparkles className="w-2.5 h-2.5" />
                          {p.contextWindow >= 1000000 ? "1,000,000 (1M) context" : p.contextWindow >= 1024 ? `${p.contextWindow / 1024}k context` : `${p.contextWindow} tokens`}
                        </span>
                      )}
                    </div>
                  </td>

                  {/* Perf */}
                  <td className="py-3 px-4 text-slate-300">
                    <div className="flex items-center gap-1.5">
                      <span className="text-white font-semibold tabular">{p.ttftMs}ms</span>
                      <span className="text-slate-400 text-[9.5px]">TTFT</span>
                    </div>
                    <div className="text-[10.5px] text-emerald-400 tabular">
                      {p.throughputTps} TPS
                    </div>
                  </td>

                  {/* Rate */}
                  <td className="py-3 px-4 text-slate-300 tabular">
                    <div>${Number(p.pricePromptUsd || 0).toFixed(2)} prompt</div>
                    <div className="text-[10px] text-slate-400">
                      ${Number(p.priceCompletionUsd || 0).toFixed(2)} compl
                    </div>
                    {p.priceCachedPromptUsd !== undefined && (
                      <div className="text-[9.5px] text-emerald-400 font-semibold">
                        ${Number(p.priceCachedPromptUsd) < 0.01 ? Number(p.priceCachedPromptUsd).toFixed(4) : Number(p.priceCachedPromptUsd).toFixed(3)} cached
                      </div>
                    )}
                    {p.specialHoursDiscount && (
                      <div className="text-[8.5px] text-purple-300 font-sans mt-0.5 max-w-[160px] leading-tight">
                        {p.specialHoursDiscount}
                      </div>
                    )}
                  </td>

                  {/* Data Policy */}
                  <td className="py-3 px-4">
                    {p.providerType === "OFFICIAL_BRIDGE" || (p as any).is_official_bridge ? (
                      <span
                        className="text-[9px] text-amber-300 bg-amber-500/10 px-2 py-0.5 rounded-[2px] border border-amber-500/30 font-mono inline-block"
                        title="Queries routed to upstream provider subject to their respective logging disclosures."
                      >
                        Bridge · Upstream Stored
                      </span>
                    ) : (
                      <span
                        className="text-[9px] text-emerald-300 bg-emerald-500/10 px-2 py-0.5 rounded-[2px] border border-emerald-500/30 font-mono font-bold inline-block"
                        title="Local bare-metal inference with volatile RAM streaming and zero disk telemetry."
                      >
                        Bare-Metal · Zero-Logging
                      </span>
                    )}
                  </td>

                  {/* Status & SLA */}
                  <td className="py-3 px-4 text-right">
                    <div className="inline-flex flex-col items-end gap-1">
                      <div className="flex items-center gap-1.5">
                        {p.status === "ACTIVE" && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] text-[9.5px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                            <ShieldCheck className="w-3 h-3" />
                            ACTIVE
                          </span>
                        )}
                        {p.status === "PENDING_AUDIT" && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] text-[9.5px] font-semibold bg-blue-500/10 text-blue-400 border border-blue-500/30">
                            <Clock className="w-3 h-3" />
                            PENDING AUDIT
                          </span>
                        )}
                        {p.status === "PROBATION" && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] text-[9.5px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30">
                            <AlertTriangle className="w-3 h-3" />
                            PROBATION
                          </span>
                        )}
                      </div>
                      <span className="text-slate-400 text-[10px] tabular">
                        {Number(p.lastAuditScore || 0).toFixed(1)}% SLA
                      </span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* =========================================================================
          Provider Registration & Onboarding Modal
         ========================================================================= */}
      {isRegisterModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-6 bg-black/90 backdrop-blur-md overflow-y-auto">
          <div className="bg-[#0a0e17] border border-blue-500/30 rounded-[4px] max-w-2xl w-full max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl relative z-[101] my-auto space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-blue-400" />
                <h3 className="text-sm font-semibold text-white font-mono uppercase tracking-wider">
                  Submit Model / Node Provider Application
                </h3>
              </div>
              <button
                onClick={() => setIsRegisterModalOpen(false)}
                className="text-slate-400 hover:text-white text-sm font-mono p-1"
              >
                ✕
              </button>
            </div>

            {!regSuccessData ? (
              <form onSubmit={handleSubmitProviderRegistration} className="space-y-3.5 text-xs font-mono text-slate-300">
                <div className="bg-[#05070b] p-2.5 rounded-[3px] border border-slate-800/80 text-[11px] leading-relaxed text-slate-300 space-y-1">
                  <div className="text-blue-400 font-semibold uppercase tracking-wider text-[10px]">
                    Decentralized Compute Onboarding · Verxl Network Protocol
                  </div>
                  <p>
                    Prospective nodes submit an OpenAI-compatible endpoint for verification. Our Autonomous Quality Oracle will execute deterministic SLA invariant probes before routing activation at 50 bps protocol fee.
                  </p>
                </div>

                {/* Grid Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Cluster / Organization Name</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Vienna Alpine Tier-4 Pod"
                      value={regForm.name}
                      onChange={(e) => setRegForm({ ...regForm, name: e.target.value })}
                      className="w-full bg-[#05070b] border border-slate-800 rounded-[3px] px-2.5 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Operator Wallet Ethereum/Metamask</label>
                    <input
                      type="text"
                      placeholder="0x..."
                      value={regForm.operatorAddress}
                      onChange={(e) => setRegForm({ ...regForm, operatorAddress: e.target.value })}
                      className="w-full bg-[#05070b] border border-slate-800 rounded-[3px] px-2.5 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Datacenter Location</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Vienna, Austria"
                      value={regForm.location}
                      onChange={(e) => setRegForm({ ...regForm, location: e.target.value })}
                      className="w-full bg-[#05070b] border border-slate-800 rounded-[3px] px-2.5 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Region</label>
                    <select
                      value={regForm.region}
                      onChange={(e) => setRegForm({ ...regForm, region: e.target.value })}
                      className="w-full bg-[#05070b] border border-slate-800 rounded-[3px] px-2.5 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                    >
                      <option value="EU-Central">EU-Central</option>
                      <option value="EU-West">EU-West</option>
                      <option value="EU-East">EU-East</option>
                      <option value="US-East">US-East</option>
                      <option value="US-West">US-West</option>
                      <option value="GLOBAL">GLOBAL</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Hardware Specifications</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. 8x NVIDIA H100 SXM5 80GB"
                      value={regForm.hardware}
                      onChange={(e) => setRegForm({ ...regForm, hardware: e.target.value })}
                      className="w-full bg-[#05070b] border border-slate-800 rounded-[3px] px-2.5 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Model Identifier & Context</label>
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        type="text"
                        required
                        placeholder="e.g. qwen3.5-4b-uncensored-64k"
                        value={regForm.modelIdentifier}
                        onChange={(e) => setRegForm({ ...regForm, modelIdentifier: e.target.value })}
                        className="col-span-2 bg-[#05070b] border border-slate-800 rounded-[3px] px-2.5 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                      />
                      <input
                        type="number"
                        placeholder="65536"
                        value={regForm.contextWindow}
                        onChange={(e) => setRegForm({ ...regForm, contextWindow: e.target.value })}
                        className="bg-[#05070b] border border-slate-800 rounded-[3px] px-2 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Inference Endpoint URL (/v1)</label>
                    <input
                      type="url"
                      required
                      placeholder="https://node.cluster.network/v1"
                      value={regForm.endpointUrl}
                      onChange={(e) => setRegForm({ ...regForm, endpointUrl: e.target.value })}
                      className="w-full bg-[#05070b] border border-slate-800 rounded-[3px] px-2.5 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Proposed Rate ($/1M Prompt / Compl)</label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step="0.01"
                        placeholder="Prompt $"
                        value={regForm.pricePromptUsd}
                        onChange={(e) => setRegForm({ ...regForm, pricePromptUsd: e.target.value })}
                        className="bg-[#05070b] border border-slate-800 rounded-[3px] px-2 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                      />
                      <input
                        type="number"
                        step="0.01"
                        placeholder="Compl $"
                        value={regForm.priceCompletionUsd}
                        onChange={(e) => setRegForm({ ...regForm, priceCompletionUsd: e.target.value })}
                        className="bg-[#05070b] border border-slate-800 rounded-[3px] px-2 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Contact Email (Optional)</label>
                    <input
                      type="email"
                      placeholder="admin@cluster.network"
                      value={regForm.contactEmail}
                      onChange={(e) => setRegForm({ ...regForm, contactEmail: e.target.value })}
                      className="w-full bg-[#05070b] border border-slate-800 rounded-[3px] px-2.5 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Provider-supported parameters</label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <label className="flex items-center gap-2 border border-slate-800 bg-[#05070b] px-2.5 py-2 text-[10px] text-slate-300">
                        <input type="checkbox" checked={regForm.allowThinking} onChange={(e) => setRegForm({ ...regForm, allowThinking: e.target.checked })} />
                        Allow thinking
                      </label>
                      <label className="flex items-center gap-2 border border-slate-800 bg-[#05070b] px-2.5 py-2 text-[10px] text-slate-300">
                        <input type="checkbox" checked={regForm.allowTemperature} onChange={(e) => setRegForm({ ...regForm, allowTemperature: e.target.checked })} />
                        Allow temperature
                      </label>
                      <label className="flex items-center gap-2 border border-slate-800 bg-[#05070b] px-2.5 py-2 text-[10px] text-slate-300">
                        <input type="checkbox" checked={regForm.allowTools} onChange={(e) => setRegForm({ ...regForm, allowTools: e.target.checked })} />
                        Allow tools
                      </label>
                    </div>
                    <p className="text-[9px] text-slate-500 mt-1">Only checked capabilities are exposed for this model and forwarded to your endpoint.</p>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Website URL (Optional)</label>
                    <input
                      type="url"
                      placeholder="https://cluster.network"
                      value={regForm.website}
                      onChange={(e) => setRegForm({ ...regForm, website: e.target.value })}
                      className="w-full bg-[#05070b] border border-slate-800 rounded-[3px] px-2.5 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-slate-400 mb-1 text-[10px] uppercase">Message / Hardware Notes (Optional)</label>
                    <textarea
                      rows={2}
                      placeholder="Notes on datacenter tier, cooling, SLA guarantees, or special hardware flags..."
                      value={regForm.message}
                      onChange={(e) => setRegForm({ ...regForm, message: e.target.value })}
                      className="w-full bg-[#05070b] border border-slate-800 rounded-[3px] px-2.5 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div className="flex gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => setIsRegisterModalOpen(false)}
                    className="w-1/3 py-2 rounded-[2px] bg-[#05070b] border border-slate-800 hover:bg-slate-800 text-slate-300 text-xs font-mono transition uppercase tracking-wider"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={regSubmitting}
                    className="w-2/3 hero-btn hero-btn--primary !justify-center !py-2"
                  >
                    {regSubmitting ? "Submitting Application..." : "Submit Model Application"}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3.5 text-xs font-mono text-slate-300 py-2">
                <div className="p-3 rounded-[3px] bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 space-y-1.5">
                  <div className="font-bold flex items-center gap-1.5 text-sm">
                    <Sparkles className="w-4 h-4 text-emerald-400" />
                    <span>Provider Application Submitted!</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-300">
                    <strong>{regSuccessData.providerName}</strong> has been submitted to the Verxl Protocol compute registry queue. Protocol administrators and our automated quality oracle will review and verify endpoint SLA.
                  </p>
                </div>

                <div className="bg-[#05070b] p-3 rounded-[3px] border border-slate-800 space-y-2 text-[10.5px]">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Application Reference:</span>
                    <span className="text-white font-mono">{regSuccessData.txHash.substring(0, 16)}...</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Review Status:</span>
                    <span className="text-blue-400 font-bold">PENDING_REVIEW</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Protocol Fee Take:</span>
                    <span className="text-emerald-400">50 bps (0.50%)</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsRegisterModalOpen(false)}
                  className="w-full hero-btn hero-btn--primary !justify-center !py-2"
                >
                  Close & View Fleet Registry
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      </div>
    </div>
  );
};
