// Curated open-weight models people can share from their own computer through Ollama (verxl "local" models).
// Every tag below was verified against the Ollama registry or Hugging Face. Sizes are the download in GB;
// `mem` is the memory the model needs to run smoothly (GPU VRAM, or unified memory on Apple Silicon).
// Prices are per million tokens (USD) and only a starting reference: live prices come from sharers (see market.ts).

export type SmartnessTier = "quick" | "balanced" | "smart" | "flagship";
export type SmartnessLevel = 1 | 2 | 3 | 4;

export type SmartnessTierInfo = {
  id: SmartnessTier;
  level: SmartnessLevel;
  label: string;
  short: string;
  blurb: string;
  modelId: string;
};

export const SMARTNESS_TIERS: SmartnessTierInfo[] = [
  {
    id: "quick",
    level: 1,
    label: "Quick",
    short: "Level 1",
    blurb: "Fast everyday chat, summaries, and light tasks",
    modelId: "local/tier/quick",
  },
  {
    id: "balanced",
    level: 2,
    label: "Balanced",
    short: "Level 2",
    blurb: "Solid daily writing, vision, and general work",
    modelId: "local/tier/balanced",
  },
  {
    id: "smart",
    level: 3,
    label: "Smart",
    short: "Level 3",
    blurb: "Deep reasoning, complex coding, and long context",
    modelId: "local/tier/smart",
  },
  {
    id: "flagship",
    level: 4,
    label: "Max",
    short: "Level 4",
    blurb: "Highest local intelligence for heavy coding and analysis",
    modelId: "local/tier/flagship",
  },
];

export const smartnessTier = (id: string): SmartnessTierInfo | null =>
  SMARTNESS_TIERS.find((t) => t.id === id) || null;

export type LocalModel = {
  id: string;            // verxl model id, called as "local/<id>"
  name: string;
  maker: string;
  tag: string;           // what Ollama pulls
  size: number;          // download, GB
  mem: number;           // memory needed to share it smoothly, GB
  maxCtx: number;        // the model's own context limit
  tier: SmartnessTier;
  smartness: SmartnessLevel;
  uncensored?: boolean;
  kinds: ("chat" | "coding" | "reasoning" | "vision" | "agent" | "small")[];
  blurb: string;
  ref: [number, number]; // starting price in/out per 1M tokens
  pick?: boolean;        // verxl's recommendation for its hardware tier
};

export const LOCAL_MODELS: LocalModel[] = [
  // ---- Level 1 (Quick): 8 GB Macs, 4–6 GB GPUs
  {
    id: "lfm3-1.7b",
    name: "LFM3 1.7B",
    maker: "Liquid AI",
    tag: "lfm3:latest",
    size: 1.1,
    mem: 2.5,
    maxCtx: 32768,
    tier: "quick",
    smartness: 1,
    kinds: ["small", "agent", "chat"],
    blurb: "Liquid's fast small model for local agents and instant replies on any machine.",
    ref: [0.02, 0.06],
    pick: true,
  },
  {
    id: "qwen3.5-4b-uncensored",
    name: "Qwen 3.5 4B Uncensored",
    maker: "Qwen · HauhauCS",
    tag: "hf.co/HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive:Q4_K_M",
    size: 2.71,
    mem: 4.5,
    maxCtx: 65536,
    tier: "quick",
    smartness: 1,
    uncensored: true,
    kinds: ["small", "chat"],
    blurb: "Fast, uncensored 4B with 64K context; fits almost any laptop or 6 GB card.",
    ref: [0.05, 0.10],
    pick: true,
  },

  // ---- Level 2 (Balanced): 16 GB Macs, 8–12 GB GPUs
  {
    id: "qwen3.5-9b",
    name: "Qwen 3.5 9B",
    maker: "Qwen",
    tag: "qwen3.5:9b",
    size: 6.55,
    mem: 8,
    maxCtx: 262144,
    tier: "balanced",
    smartness: 2,
    kinds: ["chat", "reasoning", "coding"],
    blurb: "Strong all-rounder with 256K context that still fits comfortably on an 8 GB GPU.",
    ref: [0.06, 0.20],
    pick: true,
  },
  {
    id: "gemma4-12b",
    name: "Gemma 4 12B",
    maker: "Google",
    tag: "gemma4:12b",
    size: 8.02,
    mem: 10,
    maxCtx: 131072,
    tier: "balanced",
    smartness: 2,
    kinds: ["chat", "vision"],
    blurb: "Google's sharp 12B multimodal model with image understanding for 12 GB cards and 16 GB Macs.",
    ref: [0.08, 0.25],
    pick: true,
  },

  // ---- Level 3 (Smart): 16–24 GB Macs, 10–18 GB GPUs
  {
    id: "bonsai-2.5-27b",
    name: "Bonsai 2.5 27B",
    maker: "Prism ML",
    tag: "frob/ternary-bonsai-2.5:27b-q2_0",
    size: 8.3,
    mem: 10,
    maxCtx: 65536,
    tier: "smart",
    smartness: 3,
    kinds: ["chat", "reasoning", "coding"],
    blurb: "27B ternary weights in an 8.3 GB footprint; standout quality per gigabyte of VRAM.",
    ref: [0.10, 0.30],
    pick: true,
  },
  {
    id: "gpt-oss-20b",
    name: "gpt-oss 20B",
    maker: "OpenAI",
    tag: "gpt-oss:20b",
    size: 13.79,
    mem: 16,
    maxCtx: 131072,
    tier: "smart",
    smartness: 3,
    kinds: ["reasoning", "agent", "coding"],
    blurb: "OpenAI's open-weight reasoning and tool-use model for 16 GB GPUs and 24 GB Macs.",
    ref: [0.05, 0.20],
  },
  {
    id: "devstral-small-2",
    name: "Devstral Small 2",
    maker: "Mistral",
    tag: "devstral-small-2:latest",
    size: 15.18,
    mem: 18,
    maxCtx: 131072,
    tier: "smart",
    smartness: 3,
    kinds: ["coding", "agent"],
    blurb: "Mistral's dedicated software engineering and coding-agent model.",
    ref: [0.10, 0.30],
  },

  // ---- Level 4 (Max): 32 GB+ Macs, 20–24 GB+ GPUs
  {
    id: "qwen3.5-27b",
    name: "Qwen 3.5 27B",
    maker: "Qwen",
    tag: "qwen3.5:27b",
    size: 17.48,
    mem: 20,
    maxCtx: 262144,
    tier: "flagship",
    smartness: 4,
    kinds: ["chat", "reasoning", "coding"],
    blurb: "Dense 27B flagship for 24 GB cards and 32 GB Macs with 256K context.",
    ref: [0.15, 0.50],
  },
  {
    id: "qwen3-coder-30b",
    name: "Qwen3 Coder 30B",
    maker: "Qwen",
    tag: "qwen3-coder:30b",
    size: 18.56,
    mem: 21,
    maxCtx: 262144,
    tier: "flagship",
    smartness: 4,
    kinds: ["coding", "agent"],
    blurb: "Fast mixture-of-experts coding specialist with 256K context.",
    ref: [0.10, 0.35],
    pick: true,
  },
  {
    id: "glm-4.7-flash",
    name: "GLM 4.7 Flash",
    maker: "Z.ai",
    tag: "glm-4.7-flash:latest",
    size: 19.02,
    mem: 22,
    maxCtx: 131072,
    tier: "flagship",
    smartness: 4,
    kinds: ["chat", "coding", "agent"],
    blurb: "Z.ai's high-throughput agent and coding model.",
    ref: [0.10, 0.40],
  },
  {
    id: "qwen3.5-35b",
    name: "Qwen 3.5 35B",
    maker: "Qwen",
    tag: "qwen3.5:35b",
    size: 22.07,
    mem: 25,
    maxCtx: 262144,
    tier: "flagship",
    smartness: 4,
    kinds: ["chat", "reasoning"],
    blurb: "Top-tier Qwen 3.5 mixture-of-experts; flagship intelligence, quick for its size.",
    ref: [0.12, 0.45],
    pick: true,
  },
];

export const localModel = (id: string) => LOCAL_MODELS.find((m) => m.id === id) || null;
export const modelsInTier = (tier: SmartnessTier) => LOCAL_MODELS.filter((m) => m.tier === tier);

/** Memory a machine can give models: VRAM of the GPU, or ~70% of unified memory on Apple Silicon. */
export type Hardware = { kind: "apple" | "nvidia" | "amd" | "intel" | "none"; gpu: string; memGB: number; ram: number };
export function usableMem(h: Hardware): number {
  if (h.kind === "apple") return Math.max(0, h.ram * 0.7 - 1);
  if (h.kind === "nvidia" || h.kind === "amd") return h.memGB * 0.92;
  return 0;
}
/** Can this machine share at all (fast enough that people get answers in reasonable time)? */
export function canShare(h: Hardware): { ok: boolean; why: string } {
  if (h.kind === "apple") return h.ram >= 8 ? { ok: true, why: "" } : { ok: false, why: "Needs at least 8 GB of memory." };
  if ((h.kind === "nvidia" || h.kind === "amd") && h.memGB >= 4) return { ok: true, why: "" };
  if (h.kind === "nvidia" || h.kind === "amd") return { ok: false, why: `${h.gpu} has ${h.memGB} GB; sharing needs 4 GB or more.` };
  return { ok: false, why: "No suitable graphics card found. Models would run on the processor, too slowly for other people; you can still use them yourself." };
}
/** Context to run a model with: as much as fits next to the weights, rounded to a power of two, within the model's own limit. */
export function contextFor(m: LocalModel, h: Hardware): number {
  const spare = usableMem(h) - m.mem;
  const ctx = spare >= 8 ? 131072 : spare >= 4 ? 65536 : spare >= 2 ? 32768 : spare >= 0.5 ? 16384 : 8192;
  return Math.min(ctx, m.maxCtx);
}
export const fits = (m: LocalModel, h: Hardware) => usableMem(h) >= m.mem;

/** Parameters in billions, for filtering. Read from the name where it says, else known sizes. */
const KNOWN_PARAMS: Record<string, number> = {
  "devstral-small-2": 24,
  "glm-4.7-flash": 30,
  "deepseek-v4.1-flash": 284,
  "mimo-v2.6-flash": 309,
  "qwen3.5-4b-uncensored-64k": 4,
  "bonsai-2.5-27b": 27,
};
export function paramsOf(id: string, name = ""): number | null {
  const bare = id.replace(/^local\//, "");
  if (KNOWN_PARAMS[bare] != null) return KNOWN_PARAMS[bare];
  const m = /(\d+(?:\.\d+)?)\s*B\b/i.exec(name) || /-(\d+(?:\.\d+)?)b\b/i.exec(bare);
  return m ? Number(m[1]) : null;
}
