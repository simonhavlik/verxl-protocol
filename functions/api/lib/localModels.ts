// Models people can share from their own computer through Ollama (verxl "local" models). Every tag below was checked
// against the Ollama registry or Hugging Face on 2026-12-18. Sizes are the download in GB; `mem` is the memory the
// model needs to run well (GPU VRAM, or unified memory on Apple Silicon). Prices are per million tokens (USD) and
// only a starting point: the market price comes from the people sharing a model (see market.ts).
export type LocalModel = {
  id: string;            // verxl model id, called as "local/<id>"
  name: string;
  maker: string;
  tag: string;           // what Ollama pulls
  size: number;          // download, GB
  mem: number;           // memory needed to share it smoothly, GB
  maxCtx: number;        // the model's own context limit
  uncensored?: boolean;
  kinds: ("chat" | "coding" | "reasoning" | "vision" | "agent" | "small")[];
  blurb: string;
  ref: [number, number]; // starting price in/out per 1M tokens
  pick?: boolean;        // verxl's recommendation for its size
};

export const LOCAL_MODELS: LocalModel[] = [
  // ---- small: 8 GB Macs, 4-6 GB graphics cards
  { id: "lfm3-1.7b", name: "LFM3 1.7B", maker: "Liquid AI", tag: "lfm3:latest", size: 1.1, mem: 2.5, maxCtx: 32768, kinds: ["small", "agent", "chat"],
    blurb: "Liquid's newest small model, built for local agents. Very fast on anything.", ref: [0.02, 0.06], pick: true },
  { id: "lfm2.5-thinking", name: "LFM2.5 Thinking", maker: "Liquid AI", tag: "lfm2.5-thinking:latest", size: 0.73, mem: 2, maxCtx: 32768, kinds: ["small", "reasoning"],
    blurb: "Tiny reasoning model; thinks before answering.", ref: [0.02, 0.06] },
  { id: "qwen3.5-4b-uncensored", name: "Qwen 3.5 4B Uncensored", maker: "Qwen · HauhauCS", tag: "hf.co/HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive:Q4_K_M",
    size: 2.71, mem: 4.5, maxCtx: 65536, uncensored: true, kinds: ["small", "chat"],
    blurb: "The model verxl itself runs on node1: no refusals, long context for its size.", ref: [0.05, 0.10], pick: true },
  { id: "qwen3.5-4b", name: "Qwen 3.5 4B", maker: "Qwen", tag: "qwen3.5:4b", size: 3.32, mem: 5, maxCtx: 262144, kinds: ["small", "chat", "reasoning"],
    blurb: "The standard Qwen 3.5 4B with its usual safety tuning.", ref: [0.04, 0.10] },
  { id: "bonsai-2-4b", name: "Bonsai 2 4B", maker: "Prism ML", tag: "bonsai-2:4b", size: 1.58, mem: 3, maxCtx: 32768, kinds: ["small", "vision", "chat"],
    blurb: "Ternary weights: near full-precision quality in a fraction of the memory.", ref: [0.03, 0.08] },
  { id: "granite4", name: "Granite 4", maker: "IBM", tag: "granite4:latest", size: 2.1, mem: 4, maxCtx: 131072, kinds: ["small", "agent"],
    blurb: "Small, tidy tool-caller for agents.", ref: [0.03, 0.08] },
  // ---- medium: 16 GB Macs, 8 GB graphics cards
  { id: "bonsai-2-9b", name: "Bonsai 2 9B", maker: "Prism ML", tag: "bonsai-2:latest", size: 3.18, mem: 5, maxCtx: 32768, kinds: ["chat", "vision"],
    blurb: "Mid-size Bonsai: a lot of model for 3 GB.", ref: [0.05, 0.15], pick: true },
  { id: "qwen3.5-9b", name: "Qwen 3.5 9B", maker: "Qwen", tag: "qwen3.5:9b", size: 6.55, mem: 8, maxCtx: 262144, kinds: ["chat", "reasoning", "coding"],
    blurb: "Strong all-rounder that still fits an 8 GB card.", ref: [0.06, 0.20] },
  { id: "gemma4-e4b", name: "Gemma 4 E4B", maker: "Google", tag: "gemma4:e4b", size: 6.58, mem: 8, maxCtx: 131072, kinds: ["chat", "vision"],
    blurb: "Google's efficient Gemma 4; sees images.", ref: [0.05, 0.15] },
  { id: "ministral-3-8b", name: "Ministral 3 8B", maker: "Mistral", tag: "ministral-3:8b", size: 6.02, mem: 7.5, maxCtx: 131072, kinds: ["chat", "agent"],
    blurb: "Mistral's compact model, good with tools.", ref: [0.06, 0.18] },
  { id: "olmo-3-7b", name: "OLMo 3 7B", maker: "Ai2", tag: "olmo-3:7b", size: 4.47, mem: 6, maxCtx: 65536, kinds: ["chat", "reasoning"],
    blurb: "Fully open model: weights, data and training code.", ref: [0.05, 0.15] },
  { id: "gemma4-12b", name: "Gemma 4 12B", maker: "Google", tag: "gemma4:12b", size: 8.02, mem: 10, maxCtx: 131072, kinds: ["chat", "vision"],
    blurb: "Bigger Gemma 4 for 12 GB cards and 16 GB Macs.", ref: [0.08, 0.25] },
  // ---- large: 24-32 GB Macs, 10-16 GB graphics cards
  { id: "bonsai-2.5-27b", name: "Bonsai 2.5 27B", maker: "Prism ML", tag: "frob/ternary-bonsai-2.5:27b-q2_0", size: 8.3, mem: 10, maxCtx: 65536, kinds: ["chat", "reasoning", "coding"],
    blurb: "The model behind verxl's bonsai-2.5-27b: 27B quality in 8 GB, Ollama build of prism-ml's ternary weights.", ref: [0.10, 0.30], pick: true },
  { id: "bonsai-2-27b", name: "Bonsai 2 27B", maker: "Prism ML", tag: "bonsai-2:27b", size: 8.26, mem: 10, maxCtx: 32768, kinds: ["chat", "vision"],
    blurb: "Prism ML's official Ollama Bonsai 2 at 27B.", ref: [0.09, 0.28] },
  { id: "gpt-oss-20b", name: "gpt-oss 20B", maker: "OpenAI", tag: "gpt-oss:20b", size: 13.79, mem: 16, maxCtx: 131072, kinds: ["reasoning", "agent", "coding"],
    blurb: "OpenAI's open-weight reasoning model.", ref: [0.05, 0.20] },
  { id: "devstral-small-2", name: "Devstral Small 2", maker: "Mistral", tag: "devstral-small-2:latest", size: 15.18, mem: 18, maxCtx: 131072, kinds: ["coding", "agent"],
    blurb: "Mistral's coding agent model.", ref: [0.10, 0.30] },
  { id: "qwen3.5-27b", name: "Qwen 3.5 27B", maker: "Qwen", tag: "qwen3.5:27b", size: 17.48, mem: 20, maxCtx: 262144, kinds: ["chat", "reasoning", "coding"],
    blurb: "Dense Qwen 3.5 for 24 GB cards and 32 GB Macs.", ref: [0.15, 0.50] },
  { id: "qwen3-coder-30b", name: "Qwen3 Coder 30B", maker: "Qwen", tag: "qwen3-coder:30b", size: 18.56, mem: 21, maxCtx: 262144, kinds: ["coding", "agent"],
    blurb: "Fast mixture-of-experts coder.", ref: [0.10, 0.35] },
  { id: "glm-4.7-flash", name: "GLM 4.7 Flash", maker: "Z.ai", tag: "glm-4.7-flash:latest", size: 19.02, mem: 22, maxCtx: 131072, kinds: ["chat", "coding", "agent"],
    blurb: "Z.ai's fast GLM for agents.", ref: [0.10, 0.40] },
  { id: "qwen3.5-35b", name: "Qwen 3.5 35B", maker: "Qwen", tag: "qwen3.5:35b", size: 22.07, mem: 25, maxCtx: 262144, kinds: ["chat", "reasoning"],
    blurb: "Largest Qwen 3.5 here; mixture of experts, quick for its size.", ref: [0.12, 0.45] },
  { id: "nemotron-3-nano", name: "Nemotron 3 Nano", maker: "NVIDIA", tag: "nemotron-3-nano:latest", size: 24.27, mem: 27, maxCtx: 262144, kinds: ["reasoning", "agent"],
    blurb: "NVIDIA's hybrid reasoning model.", ref: [0.10, 0.40] },
];

export const localModel = (id: string) => LOCAL_MODELS.find((m) => m.id === id) || null;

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
  "lfm2.5-thinking": 1.2, granite4: 3.4, "devstral-small-2": 24, "glm-4.7-flash": 30, "nemotron-3-nano": 30,
  "deepseek-v4.1-flash": 284, "mimo-v2.6-flash": 309, "qwen3.5-4b-uncensored-64k": 4, "bonsai-2.5-27b": 27,
};
export function paramsOf(id: string, name = ""): number | null {
  const bare = id.replace(/^local\//, "");
  if (KNOWN_PARAMS[bare] != null) return KNOWN_PARAMS[bare];
  const m = /(\d+(?:\.\d+)?)\s*B\b/i.exec(name) || /-(\d+(?:\.\d+)?)b\b/i.exec(bare);
  return m ? Number(m[1]) : null;
}
