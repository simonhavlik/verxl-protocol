// Thinking levels per model. Callers (Verxl chat, apps, agents) ask for one level on a common scale; every route
// step gets the nearest level its own model really supports, in that provider's own parameter format.
// Measured 2026-11-28: ChatGPT's current models take none/low/medium/high/xhigh and reject "minimal"; Kilo accepts
// any value, but Reflection Beam and kilo-auto always think, Particle-1 and ERNIE only switch thinking off or on;
// Bonsai's template knows off, medium and xhigh. Unknown models get the level as reasoning_effort, and the router
// retries without it if the provider rejects it.

export const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;
export type Level = (typeof LEVELS)[number];

const ALL: Level[] = ["off", "low", "medium", "high", "xhigh"];
const RULES: { preset: string | null; match: RegExp; levels: Level[] }[] = [
  { preset: "chatgpt", match: /./, levels: ["off", "low", "medium", "high", "xhigh"] },
  { preset: "verxl", match: /^bonsai/, levels: ["off", "medium", "high"] },
  { preset: "verxl", match: /./, levels: ["off", "low", "medium", "high"] },
  { preset: null, match: /reflection\/beam|^kilo-auto\//, levels: ["medium"] },            // always thinks
  { preset: null, match: /particle-1|ernie-/, levels: ["off", "medium"] },                  // thinking on or off only
  { preset: "openai", match: /^(gpt-5|gpt-6|o\d)/, levels: ["off", "low", "medium", "high", "xhigh"] },
];

/** The levels this model supports, or null when unknown (then the requested level is passed through as is). */
export function levelsFor(preset: string, model: string): Level[] | null {
  const m = model.toLowerCase();
  for (const r of RULES) if ((r.preset === null || r.preset === preset) && r.match.test(m)) return r.levels;
  return null;
}

/** The level a request asks for, from any of the common spellings; undefined when it doesn't say. */
export function requestedLevel(body: any): Level | undefined {
  const raw = body?.reasoning?.effort ?? body?.reasoning_effort ?? body?.chat_template_kwargs?.reasoning_effort ?? body?.think ?? body?.enable_thinking
    ?? (body?.chat_template_kwargs?.enable_thinking === false ? false : undefined);
  if (raw === undefined || raw === null) return undefined;
  if (raw === false) return "off";
  if (raw === true) return "medium";
  const v = String(raw).trim().toLowerCase();
  if (["off", "none", "false", "0", "disabled"].includes(v)) return "off";
  if (["on", "true", "auto", "enabled", "default"].includes(v)) return "medium";
  if (v === "max") return "xhigh";
  return (LEVELS as readonly string[]).includes(v) ? (v as Level) : undefined;
}

/** The supported level closest to the one asked for (off falls back to the lowest the model has). */
export function nearest(want: Level, have: Level[]): Level {
  if (have.includes(want)) return want;
  const idx = (l: Level) => LEVELS.indexOf(l);
  return [...have].sort((a, b) => Math.abs(idx(a) - idx(want)) - Math.abs(idx(b) - idx(want)) || idx(a) - idx(b))[0];
}

const THINK_KEYS = ["reasoning_effort", "reasoning", "think", "enable_thinking"];

/** The request body for one route step, with thinking set the way that model understands it. */
export function thinkFor(body: any, preset: string, model: string): { body: any; level: Level | undefined } {
  const want = requestedLevel(body);
  if (!want) return { body, level: undefined };
  const have = levelsFor(preset, model);
  const level = have ? nearest(want, have) : want;
  const out: any = { ...body };
  for (const k of THINK_KEYS) delete out[k];
  if (out.chat_template_kwargs) {
    const { enable_thinking, reasoning_effort, ...rest } = out.chat_template_kwargs;
    out.chat_template_kwargs = Object.keys(rest).length ? rest : undefined;
    if (!out.chat_template_kwargs) delete out.chat_template_kwargs;
  }
  // a model that always thinks gets no setting at all; everyone else gets the OpenAI-style reasoning_effort
  if (!(have && have.length === 1 && have[0] !== "off")) out.reasoning_effort = level === "off" ? "none" : level;
  return { body: out, level };
}

/** The same body with every thinking setting removed (for a provider that rejected the setting). */
export function withoutThink(body: any): any {
  const out: any = { ...body };
  for (const k of THINK_KEYS) delete out[k];
  return out;
}

/** Levels to offer in a picker for one model (unknown models: the whole scale). */
export const pickerLevels = (preset: string, model: string): Level[] => levelsFor(preset, model) || ALL;
