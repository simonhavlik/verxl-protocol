import React, { useEffect, useMemo, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Copy, ExternalLink, Search } from "lucide-react";

type LiveModel = {
  id: string;
  name?: string;
  kind?: string;
  is_official_bridge?: boolean;
  context_window?: number;
  context_length?: number;
  max_model_len?: number;
  pricing?: {
    prompt_usd_per_1m?: number;
    completion_usd_per_1m?: number;
    prompt?: number;
    completion?: number;
  };
  capabilities?: { reasoning?: boolean; tools?: boolean; temperature?: boolean };
};

type MarketItem = {
  id: string;
  name: string;
  online: number;
  available: number;
  best_out: number | null;
  market_in: number;
  market_out: number;
  uncensored?: boolean;
  pick?: boolean;
};

type PageMeta = {
  id: string;
  group: string;
  title: string;
  description: string;
  headings: { id: string; label: string }[];
};

const PAGES: PageMeta[] = [
  {
    id: "quickstart",
    group: "Getting Started",
    title: "Quickstart",
    description: "Make your first OpenAI-compatible inference request against official providers, community nodes, or your own routes.",
    headings: [
      { id: "base-url", label: "Base URL & API key" },
      { id: "first-request", label: "First request" },
      { id: "model-namespaces", label: "Model namespaces" },
    ],
  },
  {
    id: "authentication",
    group: "Getting Started",
    title: "Authentication & Billing",
    description: "Create and fund API keys, understand public discovery endpoints, and see how clearing fees work.",
    headings: [
      { id: "bearer-auth", label: "Bearer authentication" },
      { id: "public-vs-paid", label: "Public reads vs paid calls" },
      { id: "clearing-fees", label: "Clearing & settlement" },
    ],
  },
  {
    id: "models",
    group: "Paid Inference API",
    title: "Models & Live Pricing",
    description: "Live published models from official providers and Verxl hosts, with exact context windows and per-1M token rates.",
    headings: [
      { id: "live-catalog", label: "Live model catalog" },
      { id: "discovery-fields", label: "Context & capability fields" },
    ],
  },
  {
    id: "community",
    group: "Paid Inference API",
    title: "Community Models (local/*)",
    description: "Call open-weight models hosted by other Verxl members on their own Macs and GPUs, routed to the cheapest verified node.",
    headings: [
      { id: "calling-local", label: "Calling local/<model>" },
      { id: "live-market", label: "Live market supply" },
    ],
  },
  {
    id: "completions",
    group: "Paid Inference API",
    title: "Chat Completions & Streaming",
    description: "Request fields, Server-Sent Events streaming, reasoning effort controls, and tool calling.",
    headings: [
      { id: "request-body", label: "Request body" },
      { id: "thinking", label: "Reasoning & thinking" },
      { id: "streaming", label: "Streaming (SSE)" },
    ],
  },
  {
    id: "integrations",
    group: "Paid Inference API",
    title: "Apps & Coding Harnesses",
    description: "Connect Verxl to DeepSeek Harness, OpenCode, Cursor, Cline, and standard OpenAI SDKs.",
    headings: [
      { id: "deepseek-harness", label: "DeepSeek Harness" },
      { id: "openai-sdks", label: "OpenAI SDKs" },
      { id: "ide-tools", label: "OpenCode, Cursor & Cline" },
    ],
  },
  {
    id: "share",
    group: "Share & Earn",
    title: "Share Your Computer",
    description: "Install the Verxl desktop app, run verified official Ollama models while away, and keep 95% of every token served.",
    headings: [
      { id: "desktop-install", label: "Install desktop app" },
      { id: "setup-steps", label: "Enable sharing" },
      { id: "verification-pricing", label: "Verification & pricing" },
    ],
  },
  {
    id: "routing",
    group: "Routing & Own Devices",
    title: "Personal Routes & BYOK",
    description: "Chain your own API keys, subscriptions, and self-hosted models into named fallback routes at $0 Verxl billing.",
    headings: [
      { id: "routes-overview", label: "Named routes" },
      { id: "direct-byok", label: "Direct models (byok/*)" },
      { id: "self-hosted", label: "Self-hosted local models" },
    ],
  },
  {
    id: "servers",
    group: "Routing & Own Devices",
    title: "Headless Linux Servers",
    description: "Install the headless Verxl server node on always-on Linux machines for routes, local models, and remote Verxl Code.",
    headings: [
      { id: "server-install", label: "One-line install" },
      { id: "server-cli", label: "verxl-server commands" },
    ],
  },
  {
    id: "agent-reference",
    group: "API & Agent Reference",
    title: "AI Agent Playbook & REST API",
    description: "Complete machine-readable reference so AI agents can discover models, register providers, build routes, and verify devices.",
    headings: [
      { id: "discovery", label: "Public discovery files" },
      { id: "rest-endpoints", label: "Routing & device endpoints" },
      { id: "agent-flow", label: "End-to-end agent workflow" },
    ],
  },
  {
    id: "errors-mcp",
    group: "API & Agent Reference",
    title: "Errors, Headers & MCP",
    description: "Structured error codes, response telemetry headers, and the remote Streamable HTTP MCP server.",
    headings: [
      { id: "headers", label: "Response headers" },
      { id: "error-codes", label: "Error codes" },
      { id: "mcp-server", label: "MCP server (/mcp)" },
    ],
  },
];

const GROUPS = Array.from(new Set(PAGES.map((p) => p.group)));

const fmtCtx = (n?: number | null) => {
  const v = Number(n || 0);
  if (!v) return "—";
  if (v >= 1_000_000) return `${Math.round(v / 1_000_000)}M`;
  return `${Math.round(v / 1000)}k`;
};

const fmtUsd = (v?: number | null) => {
  if (v == null || Number.isNaN(Number(v))) return "—";
  const n = Number(v);
  return `$${n > 0 && n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
};

const CodeBlock: React.FC<{ title?: string; code: string; tabs?: { label: string; code: string }[] }> = ({ title, code, tabs }) => {
  const [tabIdx, setTabIdx] = useState(0);
  const [copied, setCopied] = useState(false);
  const activeCode = tabs ? tabs[tabIdx]?.code || "" : code;

  const copy = () => {
    navigator.clipboard?.writeText(activeCode).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }).catch(() => {});
  };

  return (
    <div className="my-4 overflow-hidden rounded-md border border-white/[0.09] bg-[#06090e]">
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#0a0f16] px-3">
        {tabs ? (
          <div className="flex items-center gap-1 overflow-x-auto">
            {tabs.map((t, i) => (
              <button
                key={t.label}
                type="button"
                onClick={() => setTabIdx(i)}
                className={`border-b-2 px-2.5 py-2 font-mono text-[11px] transition-colors ${
                  i === tabIdx ? "border-[#b8f6dd] text-white" : "border-transparent text-[#7c8c93] hover:text-white"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        ) : (
          <span className="py-2 font-mono text-[11px] text-[#7c8c93]">{title || "code"}</span>
        )}
        <button
          type="button"
          onClick={copy}
          className="ml-2 inline-flex shrink-0 items-center gap-1.5 rounded px-2 py-1 font-mono text-[11px] text-[#8b989e] transition-colors hover:bg-white/[0.06] hover:text-white"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-[#b8f6dd]" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[12.5px] leading-[1.68] text-[#d3dce0]">
        <code>{activeCode}</code>
      </pre>
    </div>
  );
};

const H2: React.FC<{ id: string; children: React.ReactNode }> = ({ id, children }) => (
  <h2 id={id} className="mt-9 mb-3 scroll-mt-24 border-b border-white/[0.06] pb-2 text-[19px] font-medium tracking-[-0.02em] text-white first:mt-0">
    {children}
  </h2>
);

const P: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="mb-3.5 text-[14px] leading-[1.72] text-[#a5b3b9]">{children}</p>
);

const IC: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <code className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[12px] text-[#b8f6dd]">{children}</code>
);

const Callout: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="my-5 rounded-md border border-[#b8f6dd]/20 bg-[#b8f6dd]/[0.04] px-4 py-3 text-[13.5px] leading-relaxed text-[#c6d3d8]">
    <div className="mb-1 font-mono text-[11px] uppercase tracking-[0.08em] text-[#b8f6dd]">{title}</div>
    <div>{children}</div>
  </div>
);

export const DocsPage: React.FC<{ onNavigate?: (tab: string) => void }> = ({ onNavigate }) => {
  const initialPage = () => {
    if (typeof window === "undefined") return "quickstart";
    const h = window.location.hash.replace(/^#/, "").trim().toLowerCase();
    return PAGES.some((p) => p.id === h) ? h : "quickstart";
  };

  const [pageId, setPageId] = useState<string>(initialPage);
  const [filter, setFilter] = useState("");
  const [models, setModels] = useState<LiveModel[] | null>(null);
  const [market, setMarket] = useState<MarketItem[] | null>(null);

  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash.replace(/^#/, "").trim().toLowerCase();
      if (PAGES.some((p) => p.id === h)) setPageId(h);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    fetch("/v1/models", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: any) => setModels((j?.data || []).filter((m: any) => m && m.id && !String(m.id).startsWith("local/"))))
      .catch(() => setModels([]));
    fetch("/api/market", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: any) => setMarket(j?.models || []))
      .catch(() => setMarket([]));
  }, []);

  const goPage = (id: string) => {
    setPageId(id);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `/docs#${id}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const filteredPages = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return PAGES;
    return PAGES.filter((p) =>
      p.title.toLowerCase().includes(q) ||
      p.group.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      p.headings.some((h) => h.label.toLowerCase().includes(q))
    );
  }, [filter]);

  const idx = PAGES.findIndex((p) => p.id === pageId);
  const page = PAGES[idx >= 0 ? idx : 0];
  const prev = idx > 0 ? PAGES[idx - 1] : null;
  const next = idx >= 0 && idx < PAGES.length - 1 ? PAGES[idx + 1] : null;

  const navToApp = (tab: string, href: string) => (e: React.MouseEvent) => {
    if (onNavigate) {
      e.preventDefault();
      onNavigate(tab);
    } else if (href) {
      window.location.href = href;
    }
  };

  return (
    <div className="min-h-[calc(100vh-92px)] bg-[#070a0f] text-slate-100">
      <div className="mx-auto grid max-w-[1360px] grid-cols-1 lg:grid-cols-[256px_minmax(0,1fr)] xl:grid-cols-[256px_minmax(0,1fr)_220px]">
        {/* Left Navigation Sidebar (OpenRouter / standard docs layout) */}
        <aside className="border-b border-white/[0.07] bg-[#070a0f] px-4 py-4 lg:sticky lg:top-[92px] lg:h-[calc(100vh-92px)] lg:overflow-y-auto lg:border-b-0 lg:border-r lg:py-6">
          <div className="relative mb-4">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#65737b]" />
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter docs…"
              className="w-full rounded-md border border-white/[0.09] bg-[#0b1016] py-1.5 pl-8 pr-2.5 text-[12.5px] text-white placeholder-[#65737b] outline-none focus:border-[#b8f6dd]/50"
            />
          </div>

          {/* Mobile selector */}
          <div className="lg:hidden">
            <label className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[#65737b]">Section</label>
            <select
              value={page.id}
              onChange={(e) => goPage(e.target.value)}
              className="w-full rounded-md border border-white/15 bg-[#0b1016] px-3 py-2 text-[13px] text-white outline-none focus:border-[#b8f6dd]/60"
            >
              {GROUPS.map((g) => (
                <optgroup key={g} label={g}>
                  {PAGES.filter((p) => p.group === g).map((p) => (
                    <option key={p.id} value={p.id}>{p.title}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>

          {/* Desktop tree */}
          <nav className="hidden space-y-5 lg:block" aria-label="Documentation sections">
            {GROUPS.map((group) => {
              const items = filteredPages.filter((p) => p.group === group);
              if (!items.length) return null;
              return (
                <div key={group}>
                  <div className="mb-1.5 px-2.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.1em] text-[#607077]">
                    {group}
                  </div>
                  <ul className="space-y-0.5">
                    {items.map((item) => {
                      const active = item.id === page.id;
                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => goPage(item.id)}
                            className={`w-full rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                              active
                                ? "bg-[#b8f6dd]/10 font-medium text-[#b8f6dd]"
                                : "text-[#94a3aa] hover:bg-white/[0.04] hover:text-white"
                            }`}
                          >
                            {item.title}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </nav>
        </aside>

        {/* Main Documentation Content */}
        <article className="min-w-0 px-5 py-7 sm:px-10 lg:py-9">
          <div className="mx-auto max-w-[740px]">
            <div className="mb-2 font-mono text-[11px] text-[#7fae9d]">{page.group}</div>
            <h1 className="text-[28px] font-semibold tracking-[-0.03em] text-white sm:text-[32px]">{page.title}</h1>
            <p className="mt-2 mb-7 text-[15px] leading-[1.65] text-[#8d9ca3]">{page.description}</p>

            {/* ==================== QUICKSTART ==================== */}
            {page.id === "quickstart" && (
              <>
                <H2 id="base-url">Base URL &amp; API key</H2>
                <P>
                  Verxl implements the standard OpenAI Chat Completions API at <IC>https://verxl.com/v1</IC>.
                  Generate and fund an API key (<IC>vrxl_live_…</IC>) in the{" "}
                  <a href="/console" onClick={navToApp("console", "/console")} className="text-[#b8f6dd] underline underline-offset-2">
                    Console
                  </a>.
                </P>

                <H2 id="first-request">First request</H2>
                <CodeBlock
                  code=""
                  tabs={[
                    {
                      label: "cURL",
                      code: `curl https://verxl.com/v1/chat/completions \\
  -H "Authorization: Bearer $VERXL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "deepseek-v4.1-flash",
    "messages": [{"role": "user", "content": "Hello."}],
    "stream": true
  }'`,
                    },
                    {
                      label: "Python",
                      code: `import os
from openai import OpenAI

client = OpenAI(
    base_url="https://verxl.com/v1",
    api_key=os.environ["VERXL_API_KEY"],
)

response = client.chat.completions.create(
    model="deepseek-v4.1-flash",
    messages=[{"role": "user", "content": "Hello."}],
)
print(response.choices[0].message.content)`,
                    },
                    {
                      label: "TypeScript",
                      code: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "https://verxl.com/v1",
  apiKey: process.env.VERXL_API_KEY,
});

const response = await client.chat.completions.create({
  model: "deepseek-v4.1-flash",
  messages: [{ role: "user", content: "Hello." }],
});
console.log(response.choices[0].message.content);`,
                    },
                  ]}
                />

                <H2 id="model-namespaces">Model namespaces</H2>
                <P>The same <IC>POST /v1/chat/completions</IC> endpoint and Bearer key route across four model types depending on the <IC>model</IC> string:</P>
                <div className="my-4 overflow-x-auto rounded-md border border-white/[0.08]">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-white/[0.08] bg-[#0b1016] font-mono text-[11px] text-[#7c8c93]">
                      <tr><th className="px-3.5 py-2.5">Format</th><th className="px-3.5 py-2.5">Example</th><th className="px-3.5 py-2.5">What runs</th></tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-[#a5b3b9]">
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">Published ID</td><td className="px-3.5 py-2.5 font-mono text-[12px] text-[#b8f6dd]">deepseek-v4.1-flash</td><td className="px-3.5 py-2.5">Official provider bridge or Verxl host (billed from balance).</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">local/&lt;model&gt;</td><td className="px-3.5 py-2.5 font-mono text-[12px] text-[#b8f6dd]">local/qwen3-32b</td><td className="px-3.5 py-2.5">Other Verxl users sharing their hardware on /share (cheapest verified node).</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">&lt;route-name&gt;</td><td className="px-3.5 py-2.5 font-mono text-[12px] text-[#b8f6dd]">verxl-fast</td><td className="px-3.5 py-2.5">Your personal fallback chain configured in /routes.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">byok/&lt;id&gt;/&lt;model&gt;</td><td className="px-3.5 py-2.5 font-mono text-[12px] text-[#b8f6dd]">byok/prov_abc/my-llm</td><td className="px-3.5 py-2.5">Direct call to one of your personal BYOK or self-hosted providers.</td></tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* ==================== AUTHENTICATION ==================== */}
            {page.id === "authentication" && (
              <>
                <H2 id="bearer-auth">Bearer authentication</H2>
                <P>Pass your Verxl API key in the standard <IC>Authorization</IC> header. The same key works for inference, personal routes, device status, and programmatic routing management.</P>
                <CodeBlock
                  title="HTTP Headers"
                  code={`Authorization: Bearer vrxl_live_...
X-Title: my-app   # optional: groups requests in your Routing stats`}
                />
                <P>Missing, malformed, or revoked keys always return <IC>401 Unauthorized</IC> with a structured JSON error and never fall back to an anonymous tier.</P>

                <H2 id="public-vs-paid">Public reads vs paid calls</H2>
                <P>Discovery endpoints require no API key, so users and AI agents can inspect live models and pricing before signing in:</P>
                <ul className="mb-4 list-disc space-y-1.5 pl-5 text-[14px] text-[#a5b3b9]">
                  <li><IC>GET /v1/models</IC> — published models, context windows, capabilities, and per-1M token pricing (includes your personal routes when authenticated).</li>
                  <li><IC>GET /api/market</IC> — live community-shared <IC>local/*</IC> models, online sharers, and market prices.</li>
                  <li><IC>GET /llms.txt</IC> &amp; <IC>GET /openapi.json</IC> — machine-readable documentation and OpenAPI 3.1 schema.</li>
                  <li><IC>GET /api/health</IC> — edge and protocol health check.</li>
                </ul>

                <H2 id="clearing-fees">Clearing &amp; settlement</H2>
                <P>Fund your balance in the <a href="/console" onClick={navToApp("console", "/console")} className="text-[#b8f6dd] underline underline-offset-2">Console</a> (non-custodial USDC deposit on Arbitrum). There is no monthly platform subscription:</P>
                <ul className="mb-4 list-disc space-y-1.5 pl-5 text-[14px] text-[#a5b3b9]">
                  <li><strong>Official bridges &amp; Verxl providers:</strong> 99.5% goes to the provider; 50 bps (0.5%) protocol clearing fee.</li>
                  <li><strong>Community shared hardware (<IC>local/*</IC>):</strong> 95% goes to the computer owner; 5% protocol fee.</li>
                  <li><strong>Personal BYOK &amp; self-hosted routes:</strong> $0 Verxl billing on your own keys and local machines.</li>
                </ul>
              </>
            )}

            {/* ==================== MODELS & LIVE PRICING ==================== */}
            {page.id === "models" && (
              <>
                <H2 id="live-catalog">Live model catalog</H2>
                <P>Fetched directly from <a href="/v1/models" target="_blank" rel="noreferrer" className="text-[#b8f6dd] underline underline-offset-2">GET /v1/models</a>. All prices are USD per 1M tokens before the 50 bps clearing fee.</P>
                <div className="my-4 overflow-x-auto rounded-md border border-white/[0.08]">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-white/[0.08] bg-[#0b1016] font-mono text-[11px] text-[#7c8c93]">
                      <tr>
                        <th className="px-3.5 py-2.5">Model ID</th>
                        <th className="px-3.5 py-2.5">Source</th>
                        <th className="px-3.5 py-2.5">Context</th>
                        <th className="px-3.5 py-2.5">Input / 1M</th>
                        <th className="px-3.5 py-2.5">Output / 1M</th>
                        <th className="px-3.5 py-2.5">Capabilities</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-[#a5b3b9]">
                      {models === null ? (
                        <tr><td colSpan={6} className="px-3.5 py-4 text-[#65737b]">Loading live models…</td></tr>
                      ) : models.length === 0 ? (
                        <tr><td colSpan={6} className="px-3.5 py-4 text-[#65737b]">No models returned. Check <IC>GET /v1/models</IC>.</td></tr>
                      ) : models.map((m) => {
                        const pIn = m.pricing?.prompt_usd_per_1m ?? m.pricing?.prompt;
                        const pOut = m.pricing?.completion_usd_per_1m ?? m.pricing?.completion;
                        const caps = [m.capabilities?.reasoning ? "reasoning" : "", m.capabilities?.tools ? "tools" : ""].filter(Boolean).join(" · ") || "chat";
                        return (
                          <tr key={m.id}>
                            <td className="px-3.5 py-2.5 font-mono text-[12px] text-white">{m.id}</td>
                            <td className="px-3.5 py-2.5">
                              <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${m.is_official_bridge || m.kind === "official" ? "border-[#9ab8d9]/35 text-[#9ab8d9]" : "border-[#b8f6dd]/30 text-[#b8f6dd]"}`}>
                                {m.is_official_bridge || m.kind === "official" ? "official" : m.kind || "verxl"}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-[12px]">{fmtCtx(m.context_window || m.context_length || m.max_model_len)}</td>
                            <td className="px-3.5 py-2.5 font-mono text-[12px]">{fmtUsd(pIn)}</td>
                            <td className="px-3.5 py-2.5 font-mono text-[12px]">{fmtUsd(pOut)}</td>
                            <td className="px-3.5 py-2.5 text-[12px]">{caps}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <H2 id="discovery-fields">Context &amp; capability fields</H2>
                <P>
                  Each entry in <IC>GET /v1/models</IC> returns the model's context window under <IC>context_window</IC>, <IC>context_length</IC>, and <IC>max_model_len</IC> so OpenAI clients and coding agents auto-configure accurately without falling back to 128k.
                </P>
                <P>
                  Each entry also declares <IC>capabilities.reasoning</IC>, <IC>capabilities.temperature</IC>, and <IC>capabilities.tools</IC>. Sending an unsupported parameter returns <IC>400</IC> with an explicit error code instead of silently ignoring it.
                </P>
              </>
            )}

            {/* ==================== COMMUNITY MODELS ==================== */}
            {page.id === "community" && (
              <>
                <H2 id="calling-local">Calling local/&lt;model&gt;</H2>
                <P>
                  Verxl members share open models from their own computers via <a href="/share" onClick={navToApp("share", "/share")} className="text-[#b8f6dd] underline underline-offset-2">/share</a>.
                  Call any shared model by prefixing its ID with <IC>local/</IC>. Verxl picks the cheapest available verified computer and streams the response through the relay.
                </P>
                <CodeBlock
                  title="cURL · Community model"
                  code={`curl https://verxl.com/v1/chat/completions \\
  -H "Authorization: Bearer $VERXL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "local/qwen3-32b",
    "messages": [{"role": "user", "content": "Review this SQL query for index usage."}]
  }'`}
                />

                <H2 id="live-market">Live market supply</H2>
                <P>Live snapshot from <a href="/api/market" target="_blank" rel="noreferrer" className="text-[#b8f6dd] underline underline-offset-2">GET /api/market</a> (sorted by online availability):</P>
                <div className="my-4 overflow-x-auto rounded-md border border-white/[0.08]">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-white/[0.08] bg-[#0b1016] font-mono text-[11px] text-[#7c8c93]">
                      <tr>
                        <th className="px-3.5 py-2.5">Model ID</th>
                        <th className="px-3.5 py-2.5">Sharers</th>
                        <th className="px-3.5 py-2.5">Best Out / 1M</th>
                        <th className="px-3.5 py-2.5">Market In / Out</th>
                        <th className="px-3.5 py-2.5">Build</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-[#a5b3b9]">
                      {market === null ? (
                        <tr><td colSpan={5} className="px-3.5 py-4 text-[#65737b]">Loading live market…</td></tr>
                      ) : [...market]
                        .sort((a, b) => (b.available || 0) - (a.available || 0) || Number(Boolean(b.pick)) - Number(Boolean(a.pick)))
                        .slice(0, 14)
                        .map((m) => (
                          <tr key={m.id}>
                            <td className="px-3.5 py-2.5 font-mono text-[12px] text-white">local/{m.id}</td>
                            <td className="px-3.5 py-2.5 text-[12px]">
                              <span className={`mr-1.5 inline-block h-1.5 w-1.5 rounded-full ${m.available ? "bg-[#b8f6dd]" : "bg-white/20"}`} />
                              {m.available ? `${m.available} online` : m.online ? `${m.online} paused` : "none yet"}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-[12px] text-white">{fmtUsd(m.best_out ?? m.market_out)}</td>
                            <td className="px-3.5 py-2.5 font-mono text-[12px]">{fmtUsd(m.market_in)} / {fmtUsd(m.market_out)}</td>
                            <td className="px-3.5 py-2.5">
                              <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${m.uncensored ? "border-[#d9c99a]/35 text-[#d9c99a]" : "border-white/15 text-[#8b989e]"}`}>
                                {m.uncensored ? "uncensored" : "standard"}
                              </span>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* ==================== CHAT COMPLETIONS ==================== */}
            {page.id === "completions" && (
              <>
                <H2 id="request-body">Request body</H2>
                <div className="my-4 overflow-x-auto rounded-md border border-white/[0.08]">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-white/[0.08] bg-[#0b1016] font-mono text-[11px] text-[#7c8c93]">
                      <tr><th className="px-3.5 py-2.5">Parameter</th><th className="px-3.5 py-2.5">Type</th><th className="px-3.5 py-2.5">Description</th></tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-[#a5b3b9]">
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">model</td><td className="px-3.5 py-2.5 font-mono text-[12px]">string</td><td className="px-3.5 py-2.5">Required. Model ID, <IC>local/&lt;id&gt;</IC>, route name, or <IC>byok/&lt;provider_id&gt;/&lt;model_id&gt;</IC>.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">messages</td><td className="px-3.5 py-2.5 font-mono text-[12px]">array</td><td className="px-3.5 py-2.5">Required. OpenAI message objects (<IC>system</IC>, <IC>user</IC>, <IC>assistant</IC>, <IC>tool</IC>).</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">stream</td><td className="px-3.5 py-2.5 font-mono text-[12px]">boolean</td><td className="px-3.5 py-2.5">When <IC>true</IC>, streams OpenAI SSE chunks ending in <IC>data: [DONE]</IC>.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">temperature</td><td className="px-3.5 py-2.5 font-mono text-[12px]">number</td><td className="px-3.5 py-2.5">0–2 (default 0.7).</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">max_tokens</td><td className="px-3.5 py-2.5 font-mono text-[12px]">integer</td><td className="px-3.5 py-2.5">Output token cap. Small reasoning models (Qwen 3.5 4B) floor at 256 so answers are never truncated empty.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">think</td><td className="px-3.5 py-2.5 font-mono text-[12px]">bool | string</td><td className="px-3.5 py-2.5"><IC>false</IC>/<IC>off</IC>, <IC>true</IC>/<IC>medium</IC>, <IC>low</IC>, <IC>high</IC>, <IC>max</IC>. Alias: <IC>enable_thinking</IC>.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">reasoning_effort</td><td className="px-3.5 py-2.5 font-mono text-[12px]">string</td><td className="px-3.5 py-2.5"><IC>none</IC>, <IC>minimal</IC>, <IC>low</IC>, <IC>medium</IC>, <IC>high</IC>, <IC>xhigh</IC>, <IC>max</IC>.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">tools</td><td className="px-3.5 py-2.5 font-mono text-[12px]">array</td><td className="px-3.5 py-2.5">OpenAI tool / function definitions.</td></tr>
                    </tbody>
                  </table>
                </div>

                <H2 id="thinking">Reasoning &amp; thinking</H2>
                <P>Thinking is caller-controlled — Verxl passes your <IC>think</IC> / <IC>reasoning_effort</IC> setting through and echoes the resolved level in <IC>X-Verxl-Reasoning-Effort</IC>.</P>
                <CodeBlock
                  title="JSON · Reasoning request"
                  code={`{
  "model": "deepseek-v4.1-flash",
  "messages": [{"role": "user", "content": "Prove sqrt(2) is irrational."}],
  "reasoning_effort": "high",
  "temperature": 0.7
}`}
                />

                <H2 id="streaming">Streaming (SSE)</H2>
                <P>Set <IC>"stream": true</IC> to receive standard <IC>text/event-stream</IC> chunks with <IC>choices[0].delta.content</IC> (and <IC>reasoning_content</IC> when reasoning is active), terminated by <IC>data: [DONE]</IC>.</P>
              </>
            )}

            {/* ==================== INTEGRATIONS ==================== */}
            {page.id === "integrations" && (
              <>
                <H2 id="deepseek-harness">DeepSeek Harness (~/.dsh)</H2>
                <P>
                  Add your Verxl API key to <IC>~/.dsh/.credentials.yaml</IC> and register <IC>verxl</IC> under <IC>llm-pi-ai.config.providers</IC> in <IC>~/.dsh/profiles/desktop/cordis.patch.yml</IC>.
                  You can list official models, your named routes, or direct personal models (<IC>byok/&lt;provider_id&gt;/&lt;model_id&gt;</IC>).
                </P>
                <CodeBlock
                  title="~/.dsh/.credentials.yaml"
                  code={`refs:
  VERXL_API_KEY: vrxl_live_...`}
                />
                <CodeBlock
                  title="~/.dsh/profiles/desktop/cordis.patch.yml"
                  code={`- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      verxl:
        displayName: Verxl
        apiKeyEnv: VERXL_API_KEY
        api: openai-completions
        baseURL: https://verxl.com/v1
        reasoning: max
        models:
          - id: deepseek-v4.1-flash
            name: DeepSeek V4.1 Flash (Verxl)
            contextWindow: 1000000
            maxTokens: 65536
            input: [text]
            reasoningEfforts: { off: off, low: low, high: high, max: max }
            compat:
              supportsStore: false
              supportsDeveloperRole: false
              maxTokensField: max_tokens
              requiresReasoningContentOnAssistantMessages: true
              thinkingFormat: deepseek`}
                />

                <H2 id="openai-sdks">OpenAI SDKs</H2>
                <P>Drop-in compatible with official OpenAI Python, Node/TypeScript, Go, and Rust SDKs by overriding <IC>base_url</IC> / <IC>baseURL</IC> to <IC>https://verxl.com/v1</IC>.</P>

                <H2 id="ide-tools">OpenCode, Cursor &amp; Cline</H2>
                <P>Add a custom OpenAI-compatible provider with:</P>
                <ul className="mb-4 list-disc space-y-1.5 pl-5 text-[14px] text-[#a5b3b9]">
                  <li><strong>Base URL:</strong> <IC>https://verxl.com/v1</IC></li>
                  <li><strong>API Key:</strong> <IC>vrxl_live_…</IC></li>
                  <li><strong>Model ID:</strong> any model from <IC>/v1/models</IC>, <IC>local/&lt;id&gt;</IC>, your route name, or <IC>byok/&lt;provider_id&gt;/&lt;model_id&gt;</IC></li>
                </ul>
              </>
            )}

            {/* ==================== SHARE & EARN ==================== */}
            {page.id === "share" && (
              <>
                <H2 id="desktop-install">Install desktop app</H2>
                <P>Install the Verxl desktop app on an Apple Silicon Mac or a PC with a dedicated GPU. Downloads are verified against GitHub Release <IC>SHA256SUMS</IC> and update automatically afterward.</P>
                <CodeBlock
                  code=""
                  tabs={[
                    { label: "macOS / Linux", code: "curl -fsSL https://verxl.com/install.sh | bash" },
                    { label: "Windows (PowerShell)", code: "irm https://verxl.com/install.ps1 | iex" },
                  ]}
                />

                <H2 id="setup-steps">Enable sharing</H2>
                <ol className="mb-4 list-decimal space-y-2 pl-5 text-[14px] text-[#a5b3b9]">
                  <li>Sign in to your Verxl account inside the desktop app and open <a href="/share" onClick={navToApp("share", "/share")} className="text-[#b8f6dd] underline underline-offset-2">/share</a>.</li>
                  <li>Install or start <strong>Ollama</strong> (Verxl configures flash attention and 8-bit KV cache automatically).</li>
                  <li>Download models that fit your memory, toggle <strong>Share this computer</strong> on, and optionally enable <strong>Only when I'm away</strong> (shares after 3 minutes idle; pauses immediately when you return).</li>
                </ol>

                <H2 id="verification-pricing">Verification &amp; pricing</H2>
                <Callout title="Public market policy">
                  Public <IC>local/*</IC> sharing requires the verified official Ollama binary and layer digests matching <IC>ollama.com</IC>. Custom self-hosted engines (llama.cpp, vLLM, SGLang) are supported for personal use in <button type="button" onClick={() => goPage("routing")} className="text-[#b8f6dd] underline underline-offset-2">Personal Routing</button>.
                </Callout>
                <P>
                  You keep <strong>95%</strong> of every token served (Verxl takes 5%). Choose <IC>5% under market</IC> to win traffic automatically, <IC>at market</IC>, or set fixed input/output per-1M rates in the app or via <IC>PUT /api/market/mine</IC>.
                </P>
              </>
            )}

            {/* ==================== ROUTING & SELF-HOSTED ==================== */}
            {page.id === "routing" && (
              <>
                <H2 id="routes-overview">Named routes</H2>
                <P>
                  In <a href="/routes" onClick={navToApp("routes", "/routes")} className="text-[#b8f6dd] underline underline-offset-2">/routes</a>, add your own API keys (OpenAI, DeepSeek, Mistral, Gemini, xAI, Moonshot, OpenRouter, Kilo, etc.), sign in with your ChatGPT subscription, or connect local servers, then drag them into named fallback chains.
                </P>
                <ul className="mb-4 list-disc space-y-1.5 pl-5 text-[14px] text-[#a5b3b9]">
                  <li>Call any route by its name as <IC>"model": "my-route"</IC> using your Verxl API key.</li>
                  <li>Provider API keys are encrypted at rest and never displayed again.</li>
                  <li>Configure per-provider caps (<IC>per_min</IC>, <IC>per_hour</IC>, <IC>per_day</IC>), per-step <IC>skip_if_busy</IC>, route <IC>timeout_s</IC>, and <IC>ctx_cap</IC>.</li>
                  <li>Single-model servers auto-fill (or leave <IC>model</IC> blank and Verxl sends <IC>default</IC>).</li>
                </ul>

                <H2 id="direct-byok">Direct models (byok/*)</H2>
                <P>
                  You do not need to create a route to call a specific personal provider model. Call it directly with:
                </P>
                <CodeBlock
                  title="Direct personal provider model"
                  code={`"model": "byok/<provider_id>/<model_id>"`}
                />
                <P>
                  Discover your live and cached personal models via <IC>GET /api/routing/models</IC>, or pick them directly in Verxl Chat under <em>Choose a model → Your providers</em> (filterable by host).
                </P>

                <H2 id="self-hosted">Self-hosted local models (127.0.0.1)</H2>
                <P>Connect any local OpenAI-compatible server (llama.cpp, vLLM, SGLang, LM Studio, or a reverse-proxied GPU tunnel) to your personal routes without opening firewall ports:</P>
                <ol className="mb-4 list-decimal space-y-2 pl-5 text-[14px] text-[#a5b3b9]">
                  <li>Enable self-hosted model access on your device (Desktop app → Routes → <em>Allow self-hosted models on this device</em>, or on a Linux server run <IC>verxl-server local on</IC>).</li>
                  <li>Add a provider in <IC>/routes</IC> (or <IC>POST /api/routing/providers</IC>) with <IC>preset: "local"</IC> and loopback URL such as <IC>http://127.0.0.1:8095/v1</IC>.</li>
                  <li>Only OpenAI loopback paths (<IC>/v1/models</IC>, <IC>/v1/chat/completions</IC>, <IC>/v1/completions</IC>, <IC>/v1/embeddings</IC>, <IC>/health</IC>) are reachable by your own account.</li>
                </ol>
              </>
            )}

            {/* ==================== HEADLESS LINUX SERVERS ==================== */}
            {page.id === "servers" && (
              <>
                <H2 id="server-install">One-line install</H2>
                <P>
                  Run Verxl on always-on Linux servers, homelabs, or GPU boxes (Node 22+, systemd user service, zero GUI required). The server carries your route calls, reaches your local loopback models, and optionally runs remote <strong>Verxl Code</strong> so it appears among your machines everywhere in Verxl.
                </P>
                <CodeBlock
                  code=""
                  tabs={[
                    { label: "Interactive", code: "curl -fsSL https://verxl.com/install-server.sh | bash" },
                    {
                      label: "Non-interactive (Agents / CI)",
                      code: `VERXL_API_KEY="$VERXL_API_KEY" VERXL_NODE_NAME="my-server" \\
  curl -fsSL https://verxl.com/install-server.sh | bash`,
                    },
                  ]}
                />

                <H2 id="server-cli">verxl-server commands</H2>
                <div className="my-4 overflow-x-auto rounded-md border border-white/[0.08]">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-white/[0.08] bg-[#0b1016] font-mono text-[11px] text-[#7c8c93]">
                      <tr><th className="px-3.5 py-2.5">Command</th><th className="px-3.5 py-2.5">Action</th></tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-[#a5b3b9]">
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl-server status</td><td className="px-3.5 py-2.5">Show systemd service status and live connection capabilities.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl-server start | stop | restart</td><td className="px-3.5 py-2.5">Control <IC>verxl-node.service</IC>.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl-server logs [-f]</td><td className="px-3.5 py-2.5">Read or stream node logs.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl-server local on | off</td><td className="px-3.5 py-2.5">Enable or disable personal routes calling localhost / 127.0.0.1 OpenAI servers.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl-server code on | off</td><td className="px-3.5 py-2.5">Enable or disable remote Verxl Code (<IC>pi</IC>) on this machine.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl-server update</td><td className="px-3.5 py-2.5">Download the latest server node scripts and restart cleanly.</td></tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* ==================== AGENT REFERENCE ==================== */}
            {page.id === "agent-reference" && (
              <>
                <H2 id="discovery">Public discovery files</H2>
                <P>AI agents should read static specs directly instead of scraping HTML:</P>
                <ul className="mb-4 list-disc space-y-1.5 pl-5 text-[14px] text-[#a5b3b9]">
                  <li><a href="/llms.txt" target="_blank" rel="noreferrer" className="text-[#b8f6dd] underline underline-offset-2">GET /llms.txt</a> — concise markdown manual for LLMs and coding agents.</li>
                  <li><a href="/openapi.json" target="_blank" rel="noreferrer" className="text-[#b8f6dd] underline underline-offset-2">GET /openapi.json</a> — OpenAPI 3.1 specification (inference, market, routing &amp; devices).</li>
                  <li><a href="/v1/models" target="_blank" rel="noreferrer" className="text-[#b8f6dd] underline underline-offset-2">GET /v1/models</a> &amp; <a href="/api/market" target="_blank" rel="noreferrer" className="text-[#b8f6dd] underline underline-offset-2">GET /api/market</a> — live catalogs.</li>
                </ul>

                <H2 id="rest-endpoints">Routing &amp; device endpoints</H2>
                <P>All user management endpoints below accept <IC>Authorization: Bearer vrxl_live_…</IC>:</P>
                <div className="my-4 overflow-x-auto rounded-md border border-white/[0.08]">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-white/[0.08] bg-[#0b1016] font-mono text-[11px] text-[#7c8c93]">
                      <tr><th className="px-3.5 py-2.5">Endpoint</th><th className="px-3.5 py-2.5">Methods</th><th className="px-3.5 py-2.5">Purpose</th></tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-[#a5b3b9]">
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">/api/routing/providers</td><td className="px-3.5 py-2.5 font-mono text-[11.5px]">GET POST PATCH DELETE</td><td className="px-3.5 py-2.5">List, add (BYOK / <IC>local</IC> / <IC>clone_from</IC>), update, or remove providers.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">/api/routing/routes</td><td className="px-3.5 py-2.5 font-mono text-[11.5px]">GET PUT DELETE</td><td className="px-3.5 py-2.5">List, upsert (<IC>name</IC>, <IC>steps</IC>, <IC>settings</IC>), or delete routes.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">/api/routing/models</td><td className="px-3.5 py-2.5 font-mono text-[11.5px]">GET</td><td className="px-3.5 py-2.5">Discover live and cached models across personal providers for <IC>byok/*</IC>.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">/api/routing/test</td><td className="px-3.5 py-2.5 font-mono text-[11.5px]">POST</td><td className="px-3.5 py-2.5">Probe a provider's <IC>/models</IC> (and optional chat) via relay or device.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">/api/routing/devices</td><td className="px-3.5 py-2.5 font-mono text-[11.5px]">GET PUT DELETE</td><td className="px-3.5 py-2.5">Inspect online devices/servers and configure sticky/order &amp; fallback.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">/api/routing/stats</td><td className="px-3.5 py-2.5 font-mono text-[11.5px]">GET</td><td className="px-3.5 py-2.5">Success rate, median TTFT, and failure history (<IC>?hours=168</IC>).</td></tr>
                    </tbody>
                  </table>
                </div>

                <H2 id="agent-flow">End-to-end agent workflow</H2>
                <CodeBlock
                  title="Register a local server, build a fallback route, and verify"
                  code={`# 1. Add a personal self-hosted provider (returns provider.id, e.g. prov_abc123)
curl -s -X POST https://verxl.com/api/routing/providers \\
  -H "Authorization: Bearer $VERXL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"preset":"local","name":"My GPU Server","base_url":"http://127.0.0.1:8095/v1"}'

# 2. Check that the user's server is online with allow_local: true
curl -s https://verxl.com/api/routing/devices \\
  -H "Authorization: Bearer $VERXL_API_KEY"

# 3. Create a route (leave model "" for single-model local servers)
curl -s -X PUT https://verxl.com/api/routing/routes \\
  -H "Authorization: Bearer $VERXL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "my-private-route",
    "steps": [
      {"provider_id": "prov_abc123", "model": ""},
      {"provider_id": "prov_verxl", "model": "deepseek-v4.1-flash"}
    ],
    "settings": {"timeout_s": 90}
  }'

# 4. Verify live inference (or call directly with byok/prov_abc123/<model_id>)
curl -s https://verxl.com/v1/chat/completions \\
  -H "Authorization: Bearer $VERXL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"my-private-route","messages":[{"role":"user","content":"Reply OK"}],"max_tokens":16}'`}
                />
              </>
            )}

            {/* ==================== ERRORS & MCP ==================== */}
            {page.id === "errors-mcp" && (
              <>
                <H2 id="headers">Response headers</H2>
                <ul className="mb-4 list-disc space-y-1.5 pl-5 text-[14px] text-[#a5b3b9]">
                  <li><IC>X-Verxl-Served-By</IC> — exact provider and model that answered the request.</li>
                  <li><IC>X-Verxl-Route</IC> — route or <IC>byok/*</IC> identifier executed.</li>
                  <li><IC>X-Verxl-Reasoning-Effort</IC> — resolved thinking effort level.</li>
                </ul>

                <H2 id="error-codes">Error codes</H2>
                <P>All non-2xx responses return <IC>{`{"error":{"message":"...","type":"...","code":"..."}}`}</IC>:</P>
                <div className="my-4 overflow-x-auto rounded-md border border-white/[0.08]">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-white/[0.08] bg-[#0b1016] font-mono text-[11px] text-[#7c8c93]">
                      <tr><th className="px-3.5 py-2.5">Status</th><th className="px-3.5 py-2.5">Code / Type</th><th className="px-3.5 py-2.5">Meaning</th></tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-[#a5b3b9]">
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">400</td><td className="px-3.5 py-2.5 font-mono text-[12px]">bad_json / *_not_supported</td><td className="px-3.5 py-2.5">Malformed JSON or parameter disallowed by the chosen model.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">401</td><td className="px-3.5 py-2.5 font-mono text-[12px]">unauthorized</td><td className="px-3.5 py-2.5">Missing, invalid, or revoked <IC>vrxl_live_…</IC> Bearer key.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">402</td><td className="px-3.5 py-2.5 font-mono text-[12px]">insufficient_balance</td><td className="px-3.5 py-2.5">Balance too low for the chosen paid model; fund at /console.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">409</td><td className="px-3.5 py-2.5 font-mono text-[12px]">client_step</td><td className="px-3.5 py-2.5">App-only step needs an online device node or the Verxl desktop/mobile app.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">429</td><td className="px-3.5 py-2.5 font-mono text-[12px]">rate_limited</td><td className="px-3.5 py-2.5">Rate limit reached; honor <IC>X-RateLimit-*</IC> headers.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">503</td><td className="px-3.5 py-2.5 font-mono text-[12px]">route_exhausted</td><td className="px-3.5 py-2.5">No step answered (for example, local server offline on device). Inspect <IC>error.tried</IC>.</td></tr>
                    </tbody>
                  </table>
                </div>

                <H2 id="mcp-server">MCP server (/mcp)</H2>
                <P>Streamable HTTP endpoint at <IC>https://verxl.com/mcp</IC>. Discovery tools require no key; <IC>verxl_chat</IC> takes a funded <IC>vrxl_live_…</IC> key argument.</P>
                <div className="my-4 overflow-x-auto rounded-md border border-white/[0.08]">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-white/[0.08] bg-[#0b1016] font-mono text-[11px] text-[#7c8c93]">
                      <tr><th className="px-3.5 py-2.5">Tool</th><th className="px-3.5 py-2.5">Auth</th><th className="px-3.5 py-2.5">Description</th></tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-[#a5b3b9]">
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl_get_started</td><td className="px-3.5 py-2.5">none</td><td className="px-3.5 py-2.5">Setup instructions and public discovery URLs.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl_list_models</td><td className="px-3.5 py-2.5">none</td><td className="px-3.5 py-2.5">Live published models and pricing.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl_get_api_key</td><td className="px-3.5 py-2.5">none</td><td className="px-3.5 py-2.5">Console URL and user steps to create and fund a key.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl_payment_instructions</td><td className="px-3.5 py-2.5">none</td><td className="px-3.5 py-2.5">Treasury address, Arbitrum USDC details, and minimum deposit.</td></tr>
                      <tr><td className="px-3.5 py-2.5 font-mono text-[12px] text-white">verxl_chat</td><td className="px-3.5 py-2.5 font-mono text-[12px]">vrxl_live_…</td><td className="px-3.5 py-2.5">Execute a completion with a funded key.</td></tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* Prev / Next Footer Navigation */}
            <div className="mt-12 grid grid-cols-1 gap-3 border-t border-white/[0.08] pt-6 sm:grid-cols-2">
              {prev ? (
                <button
                  type="button"
                  onClick={() => goPage(prev.id)}
                  className="flex flex-col items-start rounded-md border border-white/[0.09] px-4 py-3 text-left transition-colors hover:border-[#b8f6dd]/40 hover:bg-white/[0.02]"
                >
                  <span className="flex items-center gap-1 font-mono text-[11px] text-[#6e7d83]">
                    <ChevronLeft className="h-3.5 w-3.5" /> Previous
                  </span>
                  <span className="mt-1 text-[14px] font-medium text-white">{prev.title}</span>
                </button>
              ) : <div />}
              {next ? (
                <button
                  type="button"
                  onClick={() => goPage(next.id)}
                  className="flex flex-col items-end rounded-md border border-white/[0.09] px-4 py-3 text-right transition-colors hover:border-[#b8f6dd]/40 hover:bg-white/[0.02]"
                >
                  <span className="flex items-center gap-1 font-mono text-[11px] text-[#6e7d83]">
                    Next <ChevronRight className="h-3.5 w-3.5" />
                  </span>
                  <span className="mt-1 text-[14px] font-medium text-white">{next.title}</span>
                </button>
              ) : <div />}
            </div>
          </div>
        </article>

        {/* Right "On This Page" TOC */}
        <aside className="hidden border-l border-white/[0.07] px-5 py-9 xl:sticky xl:top-[92px] xl:block xl:h-[calc(100vh-92px)] xl:overflow-y-auto">
          <div className="mb-2.5 font-mono text-[10.5px] uppercase tracking-[0.1em] text-[#607077]">On this page</div>
          <ul className="space-y-1.5 border-l border-white/[0.07] pl-3">
            {page.headings.map((h) => (
              <li key={h.id}>
                <a href={`#${h.id}`} className="block text-[12.5px] text-[#8b989e] transition-colors hover:text-[#b8f6dd]">
                  {h.label}
                </a>
              </li>
            ))}
          </ul>

          <div className="mt-8 border-t border-white/[0.07] pt-5 space-y-2">
            <div className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-[#607077]">Machine-readable</div>
            <a href="/llms.txt" target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-[12.5px] text-[#8b989e] hover:text-[#b8f6dd]">
              <span>llms.txt</span><ExternalLink className="h-3 w-3" />
            </a>
            <a href="/openapi.json" target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-[12.5px] text-[#8b989e] hover:text-[#b8f6dd]">
              <span>openapi.json</span><ExternalLink className="h-3 w-3" />
            </a>
            <a href="/v1/models" target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-[12.5px] text-[#8b989e] hover:text-[#b8f6dd]">
              <span>/v1/models</span><ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </aside>
      </div>
    </div>
  );
};
