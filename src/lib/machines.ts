// Each of a person's machines gets its own colour tone, the same everywhere (device list, Code chats), derived from
// the machine's id so it never changes. Hues are spread so neighbours differ; saturation stays low to fit the dark UI.
const HUES = [158, 205, 265, 32, 330, 90, 185, 12];

export function machineHue(id: string | null | undefined): number {
  if (!id) return 158;
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return HUES[h % HUES.length];
}

/** Colours for one machine: accent (text, dots), soft (tinted backgrounds), line (borders). */
export function machineTint(id: string | null | undefined) {
  const h = machineHue(id);
  return {
    hue: h,
    accent: `hsl(${h} 62% 78%)`,
    soft: `hsla(${h}, 55%, 50%, 0.07)`,
    softer: `hsla(${h}, 55%, 50%, 0.035)`,
    line: `hsla(${h}, 60%, 70%, 0.28)`,
  };
}

export const platformLabel = (p: string) =>
  p.startsWith("darwin") ? "Mac" : p.startsWith("win32") ? "Windows" : p.startsWith("linux") ? (p.endsWith("-node") ? "Linux server" : "Linux") : p.startsWith("android") ? "Android" : p || "device";

export function ago(ms: number | null | undefined): string {
  if (!ms) return "never";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}
