// Cloudflare Pages Function: /api/fetch-url
// Authenticated, SSRF-hardened HTTPS URL reader for Verxl Chat's fetch_url tool.
// Fetches a public HTTPS page and extracts clean readable text (bounded to 12 KB).

import { CORS_HEADERS } from "./lib/auth";
import { identify } from "./lib/routing";

interface Env {}

const MAX_BYTES = 256 * 1024;
const MAX_TEXT_CHARS = 12_000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
  });

function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !h ||
    h === "localhost" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h.endsWith(".local") ||
    h.endsWith(".localhost") ||
    h.endsWith(".internal") ||
    h.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (h.includes(":") && (h === "::1" || /^(fc|fd|fe[89ab])/i.test(h))) return true;
  return false;
}

function htmlToText(html: string): { title: string; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 200) : "";
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<\/?(p|div|br|li|h[1-6]|tr|section|article|blockquote|pre)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text: cleaned.slice(0, MAX_TEXT_CHARS) };
}

export const onRequestOptions: PagesFunction<Env> = async () =>
  new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestPost: PagesFunction<Env> = async ({ request }) => {
  const caller = await identify(request);
  if (!caller) return json({ error: "Authentication required." }, 401);

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  let target: URL;
  try {
    target = new URL(String(body?.url || "").trim());
  } catch {
    return json({ error: "Invalid URL." }, 400);
  }
  if (target.protocol !== "https:" || target.username || target.password || isBlockedHost(target.hostname)) {
    return json({ error: "Only public HTTPS URLs can be fetched." }, 400);
  }

  try {
    const res = await fetch(target.toString(), {
      headers: {
        Accept: "text/html, text/plain, text/markdown, application/json;q=0.9",
        "User-Agent": "Verxl-Reader/1.0 (+https://verxl.com)",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return json({ error: `HTTP ${res.status} fetching URL.` }, 502);
    const finalUrl = new URL(res.url || target.toString());
    if (finalUrl.protocol !== "https:" || isBlockedHost(finalUrl.hostname)) {
      return json({ error: "Redirect to non-public host blocked." }, 400);
    }

    const ct = (res.headers.get("Content-Type") || "").toLowerCase();
    if (!ct.includes("text/") && !ct.includes("json") && !ct.includes("xml") && !ct.includes("javascript")) {
      return json({ error: `Unsupported content type: ${ct || "binary"}` }, 415);
    }

    const reader = res.body?.getReader();
    const dec = new TextDecoder();
    let total = 0;
    let raw = "";
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BYTES) {
          raw += dec.decode(value.subarray(0, Math.max(0, value.byteLength - (total - MAX_BYTES))));
          await reader.cancel().catch(() => {});
          break;
        }
        raw += dec.decode(value, { stream: true });
      }
      raw += dec.decode();
    }

    if (ct.includes("html")) {
      const { title, text } = htmlToText(raw);
      return json({ url: finalUrl.toString(), title, text });
    }
    return json({ url: finalUrl.toString(), title: finalUrl.hostname, text: raw.trim().slice(0, MAX_TEXT_CHARS) });
  } catch (err: any) {
    return json(
      { error: err?.name === "TimeoutError" ? "Timed out fetching URL." : String(err?.message || "Failed to fetch URL.") },
      502
    );
  }
};
