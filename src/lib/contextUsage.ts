import { contextOf } from "../../functions/api/lib/context";

export type ContextCategoryId =
  | "system"
  | "memory"
  | "conversation"
  | "tools"
  | "attachments"
  | "draft";

export interface ContextCategory {
  id: ContextCategoryId;
  label: string;
  tokens: number;
  color: string;
  detail?: string;
}

export interface ContextSnapshot {
  modelName: string;
  modelId: string;
  limit: number;
  used: number;
  left: number;
  percent: number;
  overflow: number;
  source: "actual" | "estimated";
  cachedTokens?: number;
  categories: ContextCategory[];
  compactionNote: string;
  compactionThreshold?: number | null;
  compactionSaved?: number;
}

export interface UsageTokens {
  total: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const CATEGORY_COLORS: Record<ContextCategoryId, string> = {
  system: "#7c9cc4",
  memory: "#a78bfa",
  conversation: "#b8f6dd",
  tools: "#e5b869",
  attachments: "#67c7c0",
  draft: "#e2e8f0",
};

export function estimateTokens(text: string | undefined | null): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function formatTokens(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v >= 1_000_000) {
    const m = v / 1_000_000;
    return `${m % 1 === 0 ? m.toFixed(0) : m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (v >= 100_000) return `${Math.round(v / 1000)}k`;
  if (v >= 1_000) return `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(v);
}

export function formatPct(pct: number, detailed = false): string {
  if (!Number.isFinite(pct) || pct <= 0) return "0%";
  if (pct < 0.1) return detailed ? "<0.1%" : "0%";
  if (detailed) return pct >= 100 ? `${Math.round(pct)}%` : `${pct.toFixed(1).replace(/\.0$/, "")}%`;
  if (pct < 1) return "<1%";
  return `${Math.round(pct)}%`;
}

export function resolveModelContextWindow(
  modelId: string,
  opts?: {
    apiMap?: Record<string, number>;
    piWindow?: number | null;
    fallback?: number | null;
  }
): number {
  if (opts?.piWindow && opts.piWindow > 0) return Math.floor(opts.piWindow);
  if (modelId && opts?.apiMap?.[modelId] && opts.apiMap[modelId] > 0) {
    return Math.floor(opts.apiMap[modelId]);
  }
  if (opts?.fallback && opts.fallback > 0) return Math.floor(opts.fallback);
  if (modelId) return contextOf(modelId);
  return 128000;
}

export function extractUsageTokens(u: any): UsageTokens | null {
  if (!u || typeof u !== "object") return null;
  const input = Number(u.input ?? u.inputTokens ?? u.prompt_tokens ?? u.input_tokens ?? 0) || 0;
  const output = Number(u.output ?? u.outputTokens ?? u.completion_tokens ?? u.output_tokens ?? 0) || 0;
  const cacheRead =
    Number(
      u.cacheRead ??
        u.cache_read ??
        u.cache_read_input_tokens ??
        u.prompt_tokens_details?.cached_tokens ??
        0
    ) || 0;
  const cacheWrite =
    Number(u.cacheWrite ?? u.cache_write ?? u.cache_creation_input_tokens ?? 0) || 0;
  const totalRaw = Number(u.totalTokens ?? u.total_tokens ?? 0) || 0;
  // OpenAI-style prompt_tokens already includes cached_tokens; pi-style totalTokens is exact when present.
  const isOpenAIStyle = u.prompt_tokens !== undefined || u.input_tokens !== undefined;
  const computed = isOpenAIStyle ? input + output : input + output + cacheRead + cacheWrite;
  const total = totalRaw > 0 ? totalRaw : computed;
  if (total <= 0) return null;
  return { total, input, output, cacheRead, cacheWrite };
}

export function splitMessageAttachments(content: string): { prose: string; attachments: string } {
  if (!content) return { prose: "", attachments: "" };
  const marker = "\n\nAttachments:\n";
  const idx = content.indexOf(marker);
  if (idx < 0) return { prose: content, attachments: "" };
  return {
    prose: content.slice(0, idx),
    attachments: content.slice(idx + marker.length),
  };
}

/**
 * Scale estimated base categories proportionally so their integer sum matches an anchored actual token count,
 * while keeping live draft and staged attachments additive on top.
 */
function scaleBaseCategories(
  raw: Record<"system" | "memory" | "conversation" | "tools" | "attachments", number>,
  targetTotal: number,
  preferResidualInto?: "system" | "conversation"
): Record<"system" | "memory" | "conversation" | "tools" | "attachments", number> {
  const keys: Array<"system" | "memory" | "conversation" | "tools" | "attachments"> = [
    "system",
    "memory",
    "conversation",
    "tools",
    "attachments",
  ];
  const rawSum = keys.reduce((acc, k) => acc + Math.max(0, raw[k]), 0);
  const target = Math.max(0, Math.round(targetTotal));
  if (target === 0) {
    return { system: 0, memory: 0, conversation: 0, tools: 0, attachments: 0 };
  }
  if (rawSum === 0) {
    const out = { system: 0, memory: 0, conversation: 0, tools: 0, attachments: 0 };
    out[preferResidualInto || "conversation"] = target;
    return out;
  }

  // In Code (pi), the model always receives hidden system prompt + AGENTS.md + tool definitions.
  // When actual reported tokens exceed estimated visible content, attribute the uncounted overhead
  // to system/instructions rather than distorting conversation/tool proportions.
  if (preferResidualInto === "system" && target > rawSum) {
    return {
      ...raw,
      system: Math.max(0, Math.round(raw.system)) + (target - Math.round(rawSum)),
    };
  }

  const ratio = target / rawSum;
  const out = { system: 0, memory: 0, conversation: 0, tools: 0, attachments: 0 };
  let assigned = 0;
  let largestKey: (typeof keys)[number] = "conversation";
  let largestVal = -1;
  for (const k of keys) {
    const v = Math.max(0, raw[k]);
    if (v > largestVal) {
      largestVal = v;
      largestKey = k;
    }
    const scaled = Math.floor(v * ratio);
    out[k] = scaled;
    assigned += scaled;
  }
  out[largestKey] += target - assigned;
  return out;
}

export interface ChatContextInput {
  modelId: string;
  modelName: string;
  limit: number;
  isRoute: boolean;
  compactAt: number | null;
  messages: Array<{
    id: string;
    role: "user" | "assistant" | "system";
    content: string;
    metrics?: {
      promptTokens?: number;
      completionTokens?: number;
      context?: {
        source?: "actual" | "estimated";
        system?: number;
        memory?: number;
        tools?: number;
        attachments?: number;
        used?: number;
        cachedTokens?: number;
        compactionSaved?: number;
        messageCount?: number;
        keptAssistantTokens?: number;
      };
    };
  }>;
  compaction?: { summary: string; throughId: string; at: number };
  streaming?: { content: string; reasoning: string } | null;
  draftText: string;
  stagedAttachments: Array<{ name: string; text: string }>;
  memoryEnabled: boolean;
}

export function buildChatContextSnapshot(inp: ChatContextInput): ContextSnapshot {
  const limit = Math.max(1, Math.floor(inp.limit || 128000));
  const boundaryIdx = inp.compaction
    ? inp.messages.findIndex((m) => m.id === inp.compaction!.throughId)
    : -1;
  const activeMsgs =
    boundaryIdx >= 0 ? inp.messages.slice(boundaryIdx + 1) : inp.messages;

  let systemTokens = inp.compaction ? estimateTokens(inp.compaction.summary) : 0;
  let historyAttachTokens = 0;
  let convTokens = 0;

  for (const m of activeMsgs) {
    if (m.role === "system") {
      systemTokens += estimateTokens(m.content) + 4;
      continue;
    }
    const { prose, attachments } = splitMessageAttachments(m.content);
    convTokens += estimateTokens(prose) + 6;
    if (attachments) historyAttachTokens += estimateTokens(attachments);
  }

  const lastAssistant = [...inp.messages]
    .reverse()
    .find((m) => m.role === "assistant" && m.metrics?.context);
  const lastCtx = lastAssistant?.metrics?.context;

  const isStreaming = Boolean(inp.streaming);
  const streamTokens = inp.streaming
    ? estimateTokens(inp.streaming.content) + estimateTokens(inp.streaming.reasoning)
    : 0;
  convTokens += streamTokens;

  const memoryTokens = lastCtx?.memory || 0;
  const toolsTokens = lastCtx?.tools || 0;

  const canAnchorActual =
    !isStreaming &&
    lastCtx?.source === "actual" &&
    typeof lastCtx.used === "number" &&
    lastCtx.used > 0 &&
    (lastCtx.messageCount == null || lastCtx.messageCount === inp.messages.length);

  const rawBase = {
    system: systemTokens,
    memory: memoryTokens,
    conversation: convTokens,
    tools: toolsTokens,
    attachments: historyAttachTokens,
  };

  const base = canAnchorActual
    ? scaleBaseCategories(rawBase, lastCtx!.used!)
    : rawBase;

  const stagedAttachTokens = inp.stagedAttachments.reduce(
    (sum, a) => sum + estimateTokens(`[File: ${a.name}]\n${a.text}`),
    0
  );
  const draftTokens = estimateTokens(inp.draftText.trim());

  const totalAttach = base.attachments + stagedAttachTokens;
  const used =
    base.system +
    base.memory +
    base.conversation +
    base.tools +
    totalAttach +
    draftTokens;

  const left = Math.max(0, limit - used);
  const overflow = Math.max(0, used - limit);
  const percent = (used / limit) * 100;

  const categories: ContextCategory[] = [
    {
      id: "system",
      label: "System & instructions",
      tokens: base.system,
      color: CATEGORY_COLORS.system,
      detail: inp.compaction ? "incl. summary" : undefined,
    },
    {
      id: "memory",
      label: "Memory",
      tokens: base.memory,
      color: CATEGORY_COLORS.memory,
      detail: !inp.memoryEnabled
        ? "off"
        : base.memory === 0
        ? "loads on send"
        : undefined,
    },
    {
      id: "conversation",
      label: "Conversation",
      tokens: base.conversation,
      color: CATEGORY_COLORS.conversation,
      detail: isStreaming ? "streaming" : undefined,
    },
    {
      id: "tools",
      label: "Tool calls & results",
      tokens: base.tools,
      color: CATEGORY_COLORS.tools,
      detail: base.tools > 0 ? "search / charts" : undefined,
    },
    {
      id: "attachments",
      label: "Attachments & files",
      tokens: totalAttach,
      color: CATEGORY_COLORS.attachments,
      detail:
        inp.stagedAttachments.length > 0
          ? `${inp.stagedAttachments.length} staged`
          : undefined,
    },
    {
      id: "draft",
      label: "Current draft",
      tokens: draftTokens,
      color: CATEGORY_COLORS.draft,
      detail: draftTokens > 0 ? "unsent" : undefined,
    },
  ];

  const compactionNote = inp.isRoute
    ? "Routes auto-compact when falling back to a smaller model."
    : inp.compactAt != null && inp.compactAt > 0
    ? `Auto-compacts around ${formatTokens(inp.compactAt)} tokens.`
    : `Full ${formatTokens(limit)} window · no client auto-compaction.`;

  return {
    modelName: inp.modelName,
    modelId: inp.modelId,
    limit,
    used,
    left,
    percent,
    overflow,
    source: canAnchorActual ? "actual" : "estimated",
    cachedTokens: canAnchorActual ? lastCtx?.cachedTokens : undefined,
    categories,
    compactionNote,
    compactionThreshold: inp.compactAt,
    compactionSaved: lastCtx?.compactionSaved || 0,
  };
}

export interface CodeContextInput {
  modelId: string;
  modelName: string;
  limit: number;
  items: Array<{
    role: "user" | "assistant" | "note";
    blocks: Array<{
      kind: "text" | "thinking" | "tool";
      text: string;
      name?: string;
      args?: any;
      out?: string;
    }>;
  }>;
  draftText: string;
  piUsage: (UsageTokens & { itemCount?: number }) | null;
  busy: boolean;
  viewingOffline: boolean;
  memoryEnabled: boolean;
  memoryBudget?: "compact" | "auto" | "standard" | "full";
}

const PI_RESERVE_TOKENS = 8192;

export function buildCodeContextSnapshot(inp: CodeContextInput): ContextSnapshot {
  const limit = Math.max(1, Math.floor(inp.limit || 128000));
  let convTokens = 0;
  let toolTokens = 0;
  let attachTokens = 0;

  for (const it of inp.items) {
    if (it.role === "note") continue;
    for (const b of it.blocks) {
      if (b.kind === "text") {
        const t = b.text || "";
        if (t.includes("[image]")) attachTokens += 256;
        convTokens += estimateTokens(t) + 4;
      } else if (b.kind === "tool") {
        const argsStr = b.args ? (typeof b.args === "string" ? b.args : JSON.stringify(b.args)) : "";
        toolTokens += estimateTokens(b.name || "") + estimateTokens(argsStr) + estimateTokens(b.out || "") + 16;
      }
      // Finished reasoning/thinking blocks are not resent in OpenAI-completions history;
      // count thinking only while actively streaming.
      else if (b.kind === "thinking" && inp.busy) {
        convTokens += estimateTokens(b.text);
      }
    }
  }

  // Baseline estimates before the first reported turn: pi loads its coding system prompt + AGENTS.md + tool schemas.
  const estMemory =
    !inp.viewingOffline && inp.memoryEnabled
      ? inp.memoryBudget === "compact"
        ? 220
        : inp.memoryBudget === "full"
        ? 950
        : 520
      : 0;
  const estSystem = inp.viewingOffline ? 120 : 1500;

  const nonNoteCount = inp.items.filter((it) => it.role !== "note").length;
  const canAnchorActual =
    !inp.busy &&
    inp.piUsage != null &&
    inp.piUsage.total > 0 &&
    (inp.piUsage.itemCount == null || inp.piUsage.itemCount === nonNoteCount);

  const rawBase = {
    system: estSystem,
    memory: estMemory,
    conversation: convTokens,
    tools: toolTokens,
    attachments: attachTokens,
  };

  const base = canAnchorActual
    ? scaleBaseCategories(rawBase, inp.piUsage!.total, "system")
    : rawBase;

  const draftTokens = estimateTokens(inp.draftText.trim());
  const used =
    base.system +
    base.memory +
    base.conversation +
    base.tools +
    base.attachments +
    draftTokens;

  const left = Math.max(0, limit - used);
  const overflow = Math.max(0, used - limit);
  const percent = (used / limit) * 100;
  const compactThreshold = Math.max(0, limit - PI_RESERVE_TOKENS);

  const categories: ContextCategory[] = [
    {
      id: "system",
      label: "System & instructions",
      tokens: base.system,
      color: CATEGORY_COLORS.system,
      detail: inp.viewingOffline ? "read-only prompt" : "AGENTS.md + tools",
    },
    {
      id: "memory",
      label: "Memory",
      tokens: base.memory,
      color: CATEGORY_COLORS.memory,
      detail: !inp.memoryEnabled ? "off" : inp.viewingOffline ? "not loaded" : "AGENTS.md",
    },
    {
      id: "conversation",
      label: "Conversation",
      tokens: base.conversation,
      color: CATEGORY_COLORS.conversation,
      detail: inp.busy ? "running" : undefined,
    },
    {
      id: "tools",
      label: "Tool calls & results",
      tokens: base.tools,
      color: CATEGORY_COLORS.tools,
    },
    {
      id: "attachments",
      label: "Attachments & files",
      tokens: base.attachments,
      color: CATEGORY_COLORS.attachments,
    },
    {
      id: "draft",
      label: "Current draft",
      tokens: draftTokens,
      color: CATEGORY_COLORS.draft,
      detail: draftTokens > 0 ? "unsent" : undefined,
    },
  ];

  const compactionNote = inp.viewingOffline
    ? "Offline session · read-only Q&A uses a compact transcript."
    : `pi auto-compacts at ${formatTokens(compactThreshold)} (${formatTokens(PI_RESERVE_TOKENS)} reserve).`;

  return {
    modelName: inp.modelName,
    modelId: inp.modelId,
    limit,
    used,
    left,
    percent,
    overflow,
    source: canAnchorActual ? "actual" : "estimated",
    cachedTokens: canAnchorActual ? inp.piUsage?.cacheRead : undefined,
    categories,
    compactionNote,
    compactionThreshold: inp.viewingOffline ? null : compactThreshold,
  };
}
