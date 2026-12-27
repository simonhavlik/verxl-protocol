// Context windows (tokens). The provider's own model list wins when it reports one (OpenRouter does); otherwise these
// rough figures by model family, else 128k. A route's context is its cap if set, else its first step's model.
const FAMILY: [RegExp, number][] = [
  [/bonsai/i, 24576],
  [/deepseek-v4/i, 1048576],
  [/gemini/i, 1000000],
  [/gpt-6|gpt-5|o\d/i, 400000],
  [/kimi|moonshot/i, 256000],
  [/grok/i, 256000],
  [/qwen.*(4b|8b)/i, 32768],
  [/deepseek/i, 128000],
  [/mimo|qwen|glm|minimax|mistral|llama|ernie|particle|reflection/i, 128000],
];

export function contextOf(model: string, reported?: number | null): number {
  if (reported && reported > 0) return Number(reported);
  for (const [re, n] of FAMILY) if (re.test(model)) return n;
  return 128000;
}

export const fmtCtx = (n: number) => (n >= 1000000 ? `${Math.round(n / 100000) / 10}M` : `${Math.round(n / 1000)}k`);

/** The context a route offers: its cap, or the first step's model, never more than the cap. */
export function routeContext(steps: { model?: string }[], settings: { ctx_cap?: number } = {}, reported: Record<string, number> = {}): number {
  const first = steps && steps[0] ? contextOf(String(steps[0].model || ""), reported[String(steps[0].model || "")]) : 128000;
  const cap = Number(settings.ctx_cap) || 0;
  return cap > 0 ? Math.min(cap, first) : first;
}
