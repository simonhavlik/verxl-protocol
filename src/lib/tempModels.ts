// TEMPORARY (2026-11-30): Qwen 3.5 4B is offline on bulbasaur, so the online demo
// runs Bonsai 2.5 27B (Qwen3.8-27B base), the only model bulbasaur serves now.
// Every other Verxl model is shown as "Temporarily disabled" for signed-in users.
// To undo: delete this file and the lines marked TEMPORARY that use it.
export const TEMP_DEMO_MODEL = "bonsai-2.5-27b";

export const TEMP_DISABLED_MODELS = new Set([
  "qwen3.5-4b-uncensored-64k",
  "deepseek-v4.1-flash",
  "mimo-v2.6-flash",
]);

export const isTempDisabled = (modelId: string) => TEMP_DISABLED_MODELS.has(modelId);

export const TEMP_DISABLED_LABEL = "Temporarily disabled";
